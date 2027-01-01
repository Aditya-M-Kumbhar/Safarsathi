import {LookupCache} from './lookup-cache.ts';
import type {RoadPlace as CachedPlace} from '../../packages/contracts/road.ts';
import {quote} from './local-prices.ts';
import {plan,refreshAdvice,aggregateTraffic} from './route-advice.ts';
import { CommunityOperations } from './community-operations.ts';
import 'reflect-metadata';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Controller, Get, Post, Module, Req, Res } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import express, { type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { configuration, legacySiteRedirect } from './config.ts';
import { openDatabase, initializeDatabase } from './db.ts';
import { Market, DomainError } from './market.ts';
import { ManagedIdentity, returnPath, rideAlertOnboardingPath } from './oauth.ts';
import { Geoapify } from './geoapify.ts';
import { rehearseGeoapify } from './geoapify-rehearsal.ts';
import { GoogleRoutesProvider } from './google-routes.ts';
import { postgresRoutePersistence, SharedRouteCache, SmartRouter, type RouteRequestOptions, type RoutingProvider } from './routing.ts';
import { regionalValhalla } from './valhalla-router.ts';
import { SafetyOperations } from './safety.ts';
import { RideInteractions } from './ride-interactions.ts';
import { SafetyEvidence } from './safety-evidence.ts';
import { DriverOperations } from './drivers.ts';
import { DriverDocuments } from './driver-documents.ts';
import { ManagedTrips } from './managed-trips.ts';
import { TrafficIntelligence } from './traffic.ts';
import { Billing, Razorpay } from './billing.ts';
import { EmailDelivery, welcomeBatchSize } from './email.ts';
import { BrowserPush } from './browser-push.ts';
import { dispatchNotifications, markNotificationRead, notifications } from '../worker/notifications.ts';
import { listRideAlerts, cancelRideAlert, expireRideAlerts } from './ride-alerts.ts';
import { roadPreview, wgs84 } from '../../packages/contracts/road.ts';
import { policyConsentVersion } from '../../packages/contracts/policies.ts';
import { isCountryCode } from '../../packages/geo/countries.ts';
import { matchRoadJourney } from '../../packages/matching/road.ts';
import { driver, passenger, places } from '../../packages/test-fixtures/index.ts';

const config = configuration();
const db = await openDatabase(config.databaseUrl, config.dataDir);
await initializeDatabase(db, config.mode);
const identity = config.identity ? new ManagedIdentity(db, config.identity, config.origin) : null;
const roads = config.geoKey ? new Geoapify(db, config.geoKey, fetch, config.geoBudget, config.geoFallbackKeys) : null;
const googleRoutes = config.googleRoutes ? new GoogleRoutesProvider(config.googleRoutes) : null;
const valhallaRouter = regionalValhalla(config.valhallaRoutingUrl,{in:process.env.VALHALLA_IN_URL,us:process.env.VALHALLA_US_URL,
  ca:process.env.VALHALLA_CA_URL,gb:process.env.VALHALLA_GB_URL,au:process.env.VALHALLA_AU_URL,de:process.env.VALHALLA_DE_URL});
const suggestions=new LookupCache<CachedPlace[]>(384,180_000);
const sharedRouteCache = new SharedRouteCache(512, postgresRoutePersistence(db));
function routingProvidersFor(actorId: string): RoutingProvider[] {
  const byName: Record<'geoapify' | 'google' | 'valhalla', RoutingProvider | null> = {
    geoapify: roads ? roads.asProvider(actorId) : null,
    google: googleRoutes,
    valhalla: valhallaRouter,
  };
  const order: ('geoapify' | 'google' | 'valhalla')[] = [
    config.routingProvider,
    ...(['geoapify', 'valhalla', 'google'] as const).filter(name => name !== config.routingProvider),
  ];
  return order.flatMap(name => byName[name] ? [byName[name]!] : []);
}
function smartRouterFor(actorId: string) {
  const providers = routingProvidersFor(actorId);
  if (!providers.length) throw new DomainError(503, 'ROUTING_UNAVAILABLE', 'Road routing is unavailable in this environment.');
  return new SmartRouter({ providers, cache: sharedRouteCache });
}
function routePortFor(actorId: string, options: RouteRequestOptions = {}) {
  return smartRouterFor(actorId).asPort(options);
}
const hasRoutingProvider = Boolean(roads || googleRoutes || valhallaRouter);
const safety = new SafetyOperations(db);
const interactions = new RideInteractions(db);
const evidence = config.identity ? new SafetyEvidence(db,safety,config.identity) : null;
async function localKey() {
  await mkdir(config.dataDir, { recursive: true });
  const keyPath = resolve(config.dataDir, 'local.key');
  try { await writeFile(keyPath, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  return readFile(keyPath, 'utf8');
}
const key = config.identity ? config.identity.csrfKey : await localKey();
const market = new Market(db, config.identity?.inviteKey || key);
const drivers = new DriverOperations(db);
const documents = config.identity ? new DriverDocuments(db,drivers,config.identity) : null;
const traffic = new TrafficIntelligence(db,key,config.trafficGraph);
const communityOperations=new CommunityOperations(db,config.identity?.encryptionKey??key);
const billing = new Billing(db,config.payments?new Razorpay(config.payments):null,config.paymentsEnabled);
const email = new EmailDelivery(db,config.email,config.origin,'emailBackfill' in config?config.emailBackfill:undefined);
if(identity)await email.configureWorker();
const browserPush = new BrowserPush(db);
if(identity)await browserPush.initialize();
if(identity)await billing.initialize();
const managedTrips = new ManagedTrips(db, market, id => routePortFor(id,{allowInternalWaypoints:true}), config.identity?.inviteKey || key,
  (id,point)=>roadProvider().nearbyLabel(id,point),traffic,(account,tx)=>billing.requireMembership(account,tx));
if (!identity) await market.seed();
let closing=false;

function sign(contents: string) { return createHmac('sha256', key).update('session:' + contents).digest('hex'); }
function cookieValue(req: Request, name: string) {
  const prefix = name + '=';
  return req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(prefix))?.slice(prefix.length);
}
function session(req: Request) {
  const cookie = cookieValue(req, 'safar_local');
  const parsed = cookie?.match(/^([\da-f-]{36})\.(\d+)\.([\da-f]{64})$/);
  if (!parsed) return undefined;
  const [, id, expiry, signature] = parsed;
  if (Number(expiry) <= Date.now() || !timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(sign(id + '.' + expiry), 'hex'))) return undefined;
  return id;
}
const webCookie = '__Host-safar_session';
const oauthCookie = '__Host-safar_login';
async function currentActor(req: Request) {
  if (identity) return identity.actor(cookieValue(req, webCookie));
  const id = session(req);
  return id ? market.actor(id) : null;
}
async function actor(req: Request) {
  const account = await currentActor(req);
  if (!account) throw new DomainError(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.');
  return account;
}
const cookies = { httpOnly: true, sameSite: 'strict' as const, secure: config.origin.startsWith('https:'), path: '/' };
const secureCookies = { ...cookies, secure: true, sameSite: 'lax' as const };
function requireFixtureTrips() {
  if (identity) throw new DomainError(409, 'RIDES_NOT_OPEN', 'Ride bookings are not open in this environment.');
}
function requireManaged() {
  if (!identity) throw new DomainError(404, 'NOT_FOUND', 'Managed ride operations require a configured pilot or production database.');
}
async function documentSession(req:Request) {
  requireManaged();
  return identity!.documentSession(cookieValue(req,webCookie));
}
function sendDocument(res:Response,file: {bytes:Buffer;type:string;kind:string},inline=false) {
  res.set('Content-Security-Policy',"default-src 'none'; sandbox");
  const extension=file.type==='application/pdf'?'pdf':file.type==='image/png'?'png':'jpg';
  res.set('Content-Disposition',`${inline?'inline':'attachment'}; filename="${file.kind}.${extension}"`);
  res.type(file.type).send(file.bytes);
}
function roadProvider() {
  if (!roads) throw new DomainError(503, 'ROUTING_UNAVAILABLE', 'Road routing is unavailable in this environment.');
  return roads;
}
async function handle(res: Response, run: () => Promise<unknown> | unknown) {
  const correlationId = randomUUID();
  res.set('Cache-Control', 'no-store').set('X-Request-Id', correlationId);
  try { const result = await run(); if (!res.headersSent) res.json(result); }
  catch (error) {
    if (error instanceof DomainError) {
      res.status(error.status).json({ code: error.code, message: error.message, correlationId, retryable: error.status >= 500 });
    } else if (error instanceof z.ZodError) {
      res.status(400).json({ code: 'INVALID_INPUT', message: error.issues[0]?.message || 'Check the submitted information.',
        fields: error.issues.map(issue => ({ path: issue.path, message: issue.message })), correlationId, retryable: false });
    } else {
      const issue = error as { name?: string; code?: string };
      console.error(JSON.stringify({ correlationId, error: issue.name, databaseCode: issue.code }));
      res.status(500).json({ code: 'INTERNAL_ERROR', message: 'The request could not be completed. Please try again.', correlationId, retryable: true });
    }
  }
}

async function bootstrapData(account: Awaited<ReturnType<typeof currentActor>>) {
  const [support, managed, billingStatus, communities] = await Promise.all([
    safety.settings(account), identity ? drivers.settings(account) : null,
    identity ? billing.settings(account) : null, market.communities(account?.id),
  ]);
  return { mode: config.mode, mapStyle: config.mapStyle, places: identity ? [] : places, bookingsOpen: !identity,
    roadPreview: hasRoutingProvider, actor: account, support, managed, billing: billingStatus, communities };
}

let guestBootstrap: Promise<Awaited<ReturnType<typeof bootstrapData>>> | undefined;
function publicBootstrap() {
  // Share only the outstanding public read. Keep session state and CSRF per request.
  guestBootstrap ??= bootstrapData(null).finally(() => { guestBootstrap = undefined; });
  return guestBootstrap;
}

@Controller('api/v1')
class Api {
  @Get('health') health(@Res() res: Response) { return handle(res, () => ({ ready: true, mode: config.mode })); }
  @Get('ready') ready(@Res() res: Response) {
    return handle(res, async () => {
      await db.query('SELECT 1');
      const revision = process.env.RENDER_GIT_COMMIT;
      if (revision && /^[a-f0-9]{40}$/.test(revision)) res.set('X-Deployment-Revision',revision);
      return { ready: true };
    });
  }
  @Get('bootstrap') bootstrap(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => {
      const account = await currentActor(req);
      const data = await (account ? bootstrapData(account) : publicBootstrap());
      return { ...data, csrfToken: identity?.csrf(cookieValue(req, webCookie)) };
    });
  }
  @Get('auth/google/start') async start(@Req() req: Request, @Res() res: Response) {
    res.set('Cache-Control', 'no-store');
    if (!identity || req.get('Sec-Fetch-Site') === 'cross-site') return res.redirect(303, '/auth');
    try {
      const started = await identity.start(req.query.next, req.query.consent);
      res.cookie(oauthCookie, started.cookie, { ...secureCookies, maxAge: 600000 });
      return res.redirect(303, started.url);
    } catch (error) {
      const reason = error instanceof DomainError && error.code === 'CONSENT_REQUIRED' ? 'consent' : 'unavailable';
      return res.redirect(303, '/auth?' + new URLSearchParams({ error: reason, next: returnPath(req.query.next) }));
    }
  }
  @Get('auth/callback') async callback(@Req() req: Request, @Res() res: Response) {
    res.set('Cache-Control', 'no-store');
    if (!identity) return res.redirect(303, '/auth');
    res.clearCookie(oauthCookie, secureCookies);
    try {
      const result = await identity.finish(req.query.code, cookieValue(req, oauthCookie));
      if(result.welcomeQueued)scheduleWelcomeEmails();
      await identity.logout(cookieValue(req, webCookie));
      res.cookie(webCookie, result.session, { ...secureCookies, maxAge: 8 * 3600000 });
      let destination = result.destination;
      if (destination.startsWith('/trip/')) {
        try {
          const account = await identity.actor(result.session);
          if (account) destination = await managedTrips.resumeAfterSignIn(account,destination);
        } catch {
          // A temporary ride lookup failure must not undo successful sign-in.
        }
      }
      return res.redirect(303, rideAlertOnboardingPath(destination));
    } catch (error) {
      return res.redirect(303, '/auth?error=' + (error instanceof DomainError && error.status === 503 ? 'unavailable' : 'retry'));
    }
  }
  @Post('auth/local') login(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => {
      if (identity) throw new DomainError(404, 'NOT_FOUND', 'This action is unavailable.');
      const { profile } = z.object({ profile: z.enum(['passenger', 'driver']), consent: z.literal(policyConsentVersion) }).strict().parse(req.body);
      const user = await market.actor(profile === 'driver' ? driver : passenger);
      const maxAge = 8 * 3600000;
      const contents = user.id + '.' + (Date.now() + maxAge);
      res.cookie('safar_local', contents + '.' + sign(contents), { ...cookies, maxAge });
      return user;
    });
  }
  @Post('auth/logout') logout(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => {
      if (identity) {
        await identity.logout(cookieValue(req, webCookie));
        res.clearCookie(webCookie, secureCookies);
      } else res.clearCookie('safar_local', cookies);
      return { ok: true };
    });
  }
  @Get('auth/mfa') factors(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => {
      if (!identity) throw new DomainError(404, 'NOT_FOUND', 'This action is unavailable.');
      return identity.factors(cookieValue(req, webCookie));
    });
  }
  @Post('auth/mfa/enroll') enroll(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => {
      if (!identity) throw new DomainError(404, 'NOT_FOUND', 'This action is unavailable.');
      return identity.enroll(cookieValue(req, webCookie));
    });
  }
  @Post('auth/mfa/verify') verifyFactor(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => {
      if (!identity) throw new DomainError(404, 'NOT_FOUND', 'This action is unavailable.');
      const { code } = z.object({ code: z.string().regex(/^\d{6}$/) }).strict().parse(req.body);
      const result = await identity.verifyFactor(cookieValue(req, webCookie), code);
      res.cookie(webCookie, result.session, { ...secureCookies, maxAge: result.maxAge });
      return { ok: true, csrfToken: identity.csrf(result.session) };
    });
  }
  private billingCountry(req:Request){
    if(!process.env.BILLING_CURRENCIES)return 'in';
    const country=req.get('X-Billing-Country')?.toLowerCase();
    if(!config.trustProxyHops||!process.env.BILLING_PROXY_SECRET||req.get('X-Billing-Proxy-Secret')!==process.env.BILLING_PROXY_SECRET||!country||!/^[a-z]{2}$/.test(country))throw new DomainError(503,'COUNTRY_UNKNOWN','Billing country could not be verified.');
    return country;
  }
  @Get('billing/quote') billingQuote(@Req() req:Request,@Res() res:Response){
    return handle(res,async()=>{requireManaged();await actor(req);return quote(this.billingCountry(req));});
  }
  @Get('billing/status') billingStatus(@Req() req: Request, @Res() res: Response) {
    return handle(res,async()=>{requireManaged();return billing.settings(await currentActor(req));});
  }
  @Get('billing/receipts') billingReceipts(@Req() req: Request, @Res() res: Response) {
    return handle(res,async()=>{requireManaged();return billing.receipts(await actor(req));});
  }
  @Post('billing/checkout') billingCheckout(@Req() req: Request, @Res() res: Response) {
    return handle(res,async()=>{requireManaged();return billing.checkout(await actor(req),req.body,this.billingCountry(req));});
  }
  @Post('billing/refresh') billingRefresh(@Req() req: Request, @Res() res: Response) {
    return handle(res,async()=>{requireManaged();return billing.refresh(await actor(req),Object.keys(req.body||{}).length?req.body:undefined);});
  }
  @Post('billing/cancel') billingCancel(@Req() req: Request, @Res() res: Response) {
    return handle(res,async()=>{requireManaged();const result=await billing.cancel(await actor(req));void billing.process().catch(()=>console.error(JSON.stringify({operation:'billing_reconcile'})));return result;});
  }
  @Post('billing/availability') billingAvailability(@Req() req: Request, @Res() res: Response) {
    return handle(res,async()=>{requireManaged();const result=await billing.setEnabled(await actor(req),req.body);void billing.process().catch(()=>console.error(JSON.stringify({operation:'billing_reconcile'})));return result;});
  }
  @Post('billing/methods') billingMethods(@Req() req: Request, @Res() res: Response) {
    return handle(res,async()=>{requireManaged();const result=await billing.setMethods(await actor(req),req.body);void billing.process().catch(()=>console.error(JSON.stringify({operation:'billing_reconcile'})));return result;});
  }
  @Get('me/rides') mine(@Req() req: Request, @Res() res: Response) { return handle(res, async () => market.mine((await actor(req)).id)); }
  @Get('me/road-drafts') drafts(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => market.roadDrafts((await actor(req)).id));
  }
  @Get('managed/points') managedPoints(@Res() res: Response) {
    return handle(res, async () => { requireManaged(); return managedTrips.points(); });
  }
  @Get('managed/vehicle') managedVehicle(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => { requireManaged(); return drivers.vehicle((await actor(req)).id); });
  }
  @Get('managed/documents') documentList(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{const session=await documentSession(req);return documents!.list(session,session.account.id);});
  }
  @Get('managed/documents/review/:id') documentReview(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{const session=await documentSession(req);return documents!.list(session,z.uuid().parse(req.params.id));});
  }
  @Get('managed/documents/file/:id') documentFile(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{sendDocument(res,await documents!.file(await documentSession(req),z.uuid().parse(req.params.id)));});
  }
  @Get('managed/documents/profile-photo') ownPhoto(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{const session=await documentSession(req);sendDocument(res,await documents!.profilePhoto(session),true);});
  }
  @Post('managed/documents/remove/:id') documentRemove(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{const session=await documentSession(req);return documents!.remove(session,z.uuid().parse(req.params.id));});
  }
  @Get('managed/trips/:id/driver-photo') driverPhoto(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{const session=await documentSession(req);sendDocument(res,await documents!.riderPhoto(session,z.uuid().parse(req.params.id)),true);});
  }
  @Get('managed/contact') managedContact(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => { requireManaged(); return managedTrips.contact(await actor(req)); });
  }
  @Post('managed/contact') saveManagedContact(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => { requireManaged(); return managedTrips.saveContact(await actor(req),req.body); });
  }
  @Post('managed/compare') compareDocuments(@Req() req:Request,@Res() res:Response){
    return handle(res,async()=>{
      z.object({consent:z.literal(true)}).parse(req.body);
      const session=await documentSession(req);
      return documents!.compare(session);
    });
  }
  @Get('admin/screening-metrics') screeningMetrics(@Req() req:Request,@Res() res:Response){
    return handle(res,async()=>drivers.monitoring(await actor(req)));
  }
  @Get('managed/verification-queue') vehicleQueue(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => { requireManaged(); return drivers.queue(await actor(req)); });
  }
  @Get('managed/my-trips') myManagedTrips(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => { requireManaged(); return managedTrips.mine(await actor(req)); });
  }
  @Post('managed/search') managedSearch(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => { requireManaged(); return managedTrips.search(await actor(req), req.body); });
  }
  @Get('managed/ride-alerts') rideAlerts(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{requireManaged();return listRideAlerts(db,(await actor(req)).id);});
  }
  @Get('managed/ride-alerts/:id') rideAlert(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{requireManaged();const rows=await listRideAlerts(db,(await actor(req)).id,z.uuid().parse(req.params.id));
      if(!rows.length)throw new DomainError(404,'NOT_FOUND','This ride alert has ended. Search again to create a new alert.');return rows[0];});
  }
  @Post('managed/ride-alerts/:id/cancel') stopRideAlert(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{requireManaged();return cancelRideAlert(db,(await actor(req)).id,z.uuid().parse(req.params.id));});
  }
  @Get('managed/trips/:id') managedTrip(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => { requireManaged(); return managedTrips.view(await actor(req), z.uuid().parse(req.params.id)); });
  }
  @Post('managed/trips/:id/meeting-plan') managedMeetingPlan(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{ requireManaged(); return managedTrips.meetingPlan(await actor(req),z.uuid().parse(req.params.id),req.body); });
  }
  @Get('managed/trips/:id/location') managedLocation(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => { requireManaged(); return managedTrips.location(await actor(req), z.uuid().parse(req.params.id)); });
  }
  @Get('managed/bookings/:id/pickup-code') pickupCode(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => { requireManaged(); return managedTrips.passengerPin(await actor(req),z.uuid().parse(req.params.id)); });
  }
  @Post('managed/bookings/:id/pickup') pickup(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => { requireManaged(); return managedTrips.recordPickup(await actor(req),z.uuid().parse(req.params.id),req.body); });
  }
  @Post('managed/trips/:id/location') managedPosition(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => {
      requireManaged();
      return managedTrips.updateLocation(await actor(req), z.uuid().parse(req.params.id), req.body);
    });
  }
  @Get('me/notifications') inbox(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => notifications(db, (await actor(req)).id));
  }
  @Get('me/push/key') pushKey(@Req() req:Request,@Res() res:Response){
    return handle(res,async()=>{requireManaged();await actor(req);return browserPush.publicKey();});
  }
  @Post('me/push/subscribe') pushSubscribe(@Req() req:Request,@Res() res:Response){
    return handle(res,async()=>{requireManaged();return browserPush.subscribe((await actor(req)).id,cookieValue(req,webCookie)!,req.body);});
  }
  @Post('me/push/unsubscribe') pushUnsubscribe(@Req() req:Request,@Res() res:Response){
    return handle(res,async()=>{requireManaged();return browserPush.unsubscribe((await actor(req)).id,req.body);});
  }
  @Get('admin/email') emailStatus(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{requireManaged();return email.status(await actor(req));});
  }
  @Post('admin/email') sendEmail(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{requireManaged();return email.send(await actor(req),z.uuid().parse(req.get('Idempotency-Key')),req.body);});
  }
  @Get('admin/email/driver/:id') driverEmail(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{requireManaged();return email.driverContact(await actor(req),z.uuid().parse(req.params.id));});
  }
  @Post('admin/email/driver/:id') sendDriverEmail(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{requireManaged();return email.send(await actor(req),z.uuid().parse(req.get('Idempotency-Key')),req.body,z.uuid().parse(req.params.id));});
  }
  @Post('notifications/:id/read') read(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => {
      if (!await markNotificationRead(db, (await actor(req)).id, z.uuid().parse(req.params.id)))
        throw new DomainError(404, 'NOT_FOUND', 'This update is unavailable.');
      return { ok: true };
    });
  }
  @Get('managed/trips/:id/chat') chat(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{requireManaged();return interactions.chat(await actor(req),z.uuid().parse(req.params.id),req.query.before?z.uuid().parse(req.query.before):undefined);});
  }
  @Post('managed/trips/:id/chat') sendChat(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{requireManaged();return interactions.send(await actor(req),z.uuid().parse(req.params.id),z.uuid().parse(req.get('Idempotency-Key')),req.body);});
  }
  @Post('managed/bookings/:id/rating') rateRide(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{requireManaged();return interactions.rate(await actor(req),z.uuid().parse(req.params.id),req.body);});
  }
  @Get('safety/evidence/:id/file') evidenceFile(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>{sendDocument(res,await evidence!.file(await documentSession(req),z.uuid().parse(req.params.id)));});
  }
  @Post('admin/safety/reports/:id/driver-access') driverAccess(@Req() req:Request,@Res() res:Response) {
    return handle(res,async()=>safety.setDriverAccess(await actor(req),z.uuid().parse(req.params.id),req.body));
  }
  @Get('safety/reports/me') reports(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => safety.mine(await actor(req)));
  }
  @Post('safety/reports') report(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => safety.submit(await actor(req), z.uuid().parse(req.get('Idempotency-Key')), req.body));
  }
  @Get('admin/safety/reports') queue(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => safety.queue(await actor(req),req.query.status??'open',req.query.page??0));
  }
  @Post('admin/safety/reports/:id/close') closeReport(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => safety.close(await actor(req), z.uuid().parse(req.params.id), req.body));
  }
  @Post('admin/safety/availability') supportAvailability(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => safety.setAvailability(await actor(req), req.body));
  }
  @Get('rides/:id') ride(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => market.viewRide((await actor(req)).id, z.uuid().parse(req.params.id)));
  }
  @Get('communities/:id/proofs/:member') proof(@Req() req:Request,@Res() res:Response){
    res.set('Cache-Control','no-store');
    return handle(res,async()=>market.proof(await actor(req),z.uuid().parse(req.params.id),z.uuid().parse(req.params.member)));
  }
  @Get('communities/:id/members') members(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => {const account=await actor(req);return market.members(account.id,z.uuid().parse(req.params.id),!!account.owner);});
  }
  @Get('admin/communities/:id/bank/:member') payoutDetails(@Req() req:Request,@Res() res:Response){
    return handle(res,async()=>communityOperations.bank(await actor(req),z.uuid().parse(req.params.id),z.uuid().parse(req.params.member)));
  }
  @Get('admin/communities') directory(@Req() req:Request,@Res() res:Response){
    return handle(res,async()=>communityOperations.directory(await actor(req)));
  }
  @Get('communities/:id/operations') communityOperations(@Req() req: Request,@Res() res: Response){
    return handle(res,async()=>{requireManaged();return communityOperations.read(await actor(req),z.uuid().parse(req.params.id));});
  }
  @Post('communities/:id/operations') communityAction(@Req() req: Request,@Res() res: Response){
    return handle(res,async()=>{requireManaged();return communityOperations.write(await actor(req),z.uuid().parse(req.params.id),req.body);});
  }
  @Get('communities/:id/invites') invitations(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => market.invitations((await actor(req)).id, z.uuid().parse(req.params.id)));
  }
  @Get('bookings/:id') booking(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => market.booking((await actor(req)).id, z.uuid().parse(req.params.id)));
  }
  @Post('search') search(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => { requireFixtureTrips(); return market.search((await actor(req)).id, req.body); });
  }
  @Post('routes/preview') preview(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => { requireFixtureTrips(); await actor(req); return market.preview(req.body); });
  }
  @Post('road/places') roadPlaces(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => {
      const { text,country } = z.object({ text: z.string().trim().min(3).max(120),
        country:z.string().refine(isCountryCode).optional() }).strict().parse(req.body);
      const search = text.normalize('NFKC').replace(/\s+/g, ' ').trim();
      const bucket = createHmac('sha256', key).update('autocomplete:' + (req.ip || req.socket.remoteAddress || 'unknown')).digest('hex');
      const cacheKey=createHmac('sha256',key).update(JSON.stringify([country,search.toLowerCase()])).digest('hex');
      return suggestions.lookup(cacheKey,()=>roadProvider().autocomplete('guest:' + bucket,search,country),places=>places.length>0);
    });
  }
  @Post('road/preview') roadRoute(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => {
      const account = await currentActor(req);
      const bucket = createHmac('sha256', key).update('autocomplete:' + (req.ip || req.socket.remoteAddress || 'unknown')).digest('hex');
      const { origin, destination, country, allowInternational, departure } = roadPreview.parse(req.body);
      const {route:result}=await plan(db,routePortFor(account?.id??'guest:'+bucket,{expectedCountry:country,allowInternational,allowInternalWaypoints:true}),origin,destination,departure?new Date(departure):new Date());
      if (!result) throw new DomainError(422, 'NO_ROAD_ROUTE', 'A route could not be found between those locations.');
      return result;
    });
  }
  @Post('road/compare') compare(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => {
      const account = await actor(req);
      const pair = z.object({ origin: wgs84, destination: wgs84 });
      const { driver, passenger } = z.object({
        driver: pair.extend({ departure: z.iso.datetime({ offset: true }) }).strict(),
        passenger: pair.extend({ ready: z.iso.datetime({ offset: true }) }).strict(),
      }).strict().parse(req.body);
      const departure = Math.ceil(Date.parse(driver.departure) / 1000);
      const ready = Math.ceil(Date.parse(passenger.ready) / 1000);
      if (Math.abs(departure - ready) > 6 * 3600 ||
          departure < Date.now() / 1000 - 120 || departure > Date.now() / 1000 + 30 * 86400)
        throw new DomainError(400, 'INVALID_TIMES', 'Choose nearby departure times within the next 30 days.');
      const anchors = (await db.query<{ id: string; label: string; lon: number; lat: number }>(`SELECT id,label,lon,lat
        FROM meeting_points WHERE vetted_at<=clock_timestamp() AND approved_until>clock_timestamp()
        AND ((lon BETWEEN $1-0.005 AND $1+0.005 AND lat BETWEEN $2-0.005 AND $2+0.005) OR
             (lon BETWEEN $3-0.005 AND $3+0.005 AND lat BETWEEN $4-0.005 AND $4+0.005)) ORDER BY id LIMIT 61`,
      [...passenger.origin, ...passenger.destination])).rows;
      if (!anchors.length) return { matches: [], partial: false, reason: 'NO_VETTED_MEETING_POINTS' };
      const routing = routePortFor(account.id);
      const baseline = await routing.route([driver.origin, driver.destination], 'drive');
      if (!baseline) throw new DomainError(422, 'NO_ROAD_ROUTE', 'A driver route could not be found between those locations.');
      const result = await matchRoadJourney({ ...driver, departure, baseline, extraMetres: 600, extraSeconds: 300, maxWaitSeconds: 120 },
        { ...passenger, ready, latestPickup: ready + 3600, latestArrival: ready + 3 * 3600, pickupWalkMax: 400, dropWalkMax: 400 },
        anchors.slice(0, 60).map(anchor => ({ id: anchor.id, label: anchor.label, point: [anchor.lon, anchor.lat] })), routing);
      return { ...result, partial: result.partial || anchors.length > 60 };
    });
  }
  @Post('invites/preview') invite(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => { await actor(req); return market.previewInvite(req.body); });
  }
  @Post('commands/:domain/:action') command(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => {
      if (req.params.domain === 'managed') {
        requireManaged();
        const account = await actor(req);
        const key = z.uuid().parse(req.get('Idempotency-Key'));
        const action = String(req.params.action);
        if (action === 'publish') return managedTrips.publish(account, key, req.body);
        return market.mutate<unknown>(account,key,'managed/' + action,req.body,tx => {
          switch (action) {
            case 'submit-vehicle': return drivers.submit(tx,account,req.body);
            case 'review-vehicle': return drivers.review(tx,account,req.body);
            case 'add-point': return drivers.addPoint(tx,account,req.body);
            case 'retire-point': return drivers.retirePoint(tx,account,req.body);
            case 'availability': return drivers.availability(tx,account,req.body);
            default: return managedTrips.command(tx,account,action,req.body);
          }
        });
      }
      if (!['community','invite','road-draft'].includes(String(req.params.domain))) requireFixtureTrips();
      if(identity&&req.params.domain==='community'&&req.params.action==='join'&&!req.body?.proof)
        throw new DomainError(400,'INVALID_INPUT','Attach a membership code or image.');
      return market.command(await actor(req), z.uuid().parse(req.get('Idempotency-Key')),
        req.params.domain + '/' + req.params.action, req.body);
    });
  }
}

@Module({ controllers: [Api] })
class AppModule {}

const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'], bodyParser: false });
const server = app.getHttpAdapter().getInstance() as express.Express;
server.disable('x-powered-by');
if (config.trustProxyHops) server.set('trust proxy', config.trustProxyHops);
server.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff').set('Referrer-Policy', 'no-referrer').set('X-Frame-Options', 'DENY');
  res.set('Permissions-Policy', 'geolocation=(self)');
  if (identity) res.set('Strict-Transport-Security', 'max-age=31536000');
  if(identity && req.method==='GET' && req.accepts('html')) {
    const canonical=legacySiteRedirect(config.origin,req.get('Host'),req.path,req.originalUrl);
    if(canonical){res.set('Cache-Control','no-store');res.redirect(302,canonical);return;}
  }
  if (req.method === 'POST' && req.path.startsWith('/api/')) {
    if(req.path==='/api/v1/billing/webhook')return next();
    const origin = req.get('Origin');
    const forwarded = req.get('Host');
    const localDirect = ['localhost:' + config.port, '127.0.0.1:' + config.port].includes(forwarded || '');
    const directOrigin = 'http://' + forwarded;
    if (!origin || (origin !== config.origin && !(!identity && localDirect && origin === directOrigin))) {
      res.status(403).json({ code: 'ORIGIN_REJECTED', message: 'This request must come from the RideNSync app.' });
      return;
    }
    const publicRoadLookup = req.path === '/api/v1/road/places' || req.path === '/api/v1/road/preview';
    if (identity && !publicRoadLookup && !identity.acceptsCsrf(cookieValue(req, webCookie), req.get('X-CSRF-Token'))) {
      res.status(403).json({ code: 'CSRF_REJECTED', message: 'Refresh this page or sign in again to continue.' });
      return;
    }
    if (!req.is((req.path==='/api/v1/managed/documents/upload'||/^\/api\/v1\/safety\/reports\/[0-9a-f-]{36}\/evidence$/i.test(req.path))?'application/octet-stream':'application/json')) {
      res.status(415).json({ code: 'UNSUPPORTED_CONTENT_TYPE', message: 'Send this request as JSON.' });
      return;
    }
  }
  next();
});
server.post('/api/v1/billing/webhook',express.raw({type:'application/json',limit:'128kb'}),(req,res)=>{
  void handle(res,async()=>{requireManaged();return billing.webhook(req.body,req.get('X-Razorpay-Signature'),req.get('X-Razorpay-Event-Id'));});
});
server.post('/api/v1/managed/documents/upload',express.raw({type:'application/octet-stream',limit:'5mb'}),(req,res)=>{
  void handle(res,async()=>{const session=await documentSession(req);return documents!.upload(session,req.query.kind,req.query.consent,req.body);});
});
server.post('/api/v1/safety/reports/:id/evidence',express.raw({type:'application/octet-stream',limit:'5mb'}),(req,res)=>{
  void handle(res,async()=>evidence!.upload(await documentSession(req),z.uuid().parse(req.params.id),req.body));
});
server.use('/api/v1/commands/community/join',express.json({limit:'700kb'}));
server.use(express.json({ limit: '24kb' }));
server.use((error: Error & { status?: number }, _req: Request, res: Response, next: NextFunction) => {
  if (!error.status) return next(error);
  res.status(error.status).json({ code: 'INVALID_BODY', message: 'The request body is malformed or too large.' });
});
const staticRoot = resolve('apps/web/dist');
server.get('/.well-known/assetlinks.json', (_req, res, next) => {
  res.sendFile(resolve(staticRoot, '.well-known/assetlinks.json'), { dotfiles: 'allow' }, (error) => {
    if (error) next(error);
  });
});
server.use(express.static(staticRoot, { index: false, fallthrough: true }));
server.use(async (req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api/') || req.path === '/api' || req.path.includes('.') || !req.accepts('html')) return next();
  const page=req.path==='/'?'home.html':req.path.toLowerCase().replace(/\/$/,'')==='/privacy'?'privacy.html':'index.html';
  res.sendFile(resolve(staticRoot, page), error => { if (error) next(); });
});
await app.init();
await app.listen(config.port, config.host);
console.log(`RideNSync ${config.mode} API listening on ${config.host}:${config.port}`);
let dispatch: Promise<void> | undefined;
function flushOutbox() {
  if (dispatch) return;
  dispatch = dispatchNotifications(db).then(() => {}, error => {
    console.error(JSON.stringify({ error: (error as Error).name, operation: 'dispatch_notifications' }));
  }).finally(() => { dispatch = undefined; });
}
const dispatcher = setInterval(flushOutbox, 5000);
dispatcher.unref();
const billingDispatcher=setInterval(()=>void billing.process().catch(()=>console.error(JSON.stringify({operation:'billing_reconcile'}))),5000);
billingDispatcher.unref();
let emailDispatch:Promise<void>|undefined;
let emailTimer:ReturnType<typeof setTimeout>|undefined;
let emailWakeRequested=false;
let emailMaintenanceAt=0;
function scheduleWelcomeEmails(delay=0){
  if(!config.email||closing)return;
  if(emailDispatch){
    if(delay===0)emailWakeRequested=true;
    return;
  }
  clearTimeout(emailTimer);
  emailTimer=setTimeout(flushEmail,delay);
  emailTimer.unref();
}
function flushEmail(){
  if(!config.email||emailDispatch||closing)return;
  let delay=60000;
  emailDispatch=(async()=>{
    if(Date.now()>=emailMaintenanceAt){
      await email.maintain();
      emailMaintenanceAt=Date.now()+60000;
    }
    await email.recoverExistingAddress().catch(()=>console.error(JSON.stringify({operation:'email_contact_recovery'})));
    const sent=await email.processWelcomeBatch();
    delay=sent===welcomeBatchSize?0:await email.nextWelcomeDelay();
  })().catch(()=>console.error(JSON.stringify({operation:'welcome_email'}))).finally(()=>{
    emailDispatch=undefined;
    const wake=emailWakeRequested;
    emailWakeRequested=false;
    scheduleWelcomeEmails(wake?0:delay);
  });
}
let pushDispatch:Promise<void>|undefined;
function flushPush(){
  if(!identity||pushDispatch)return;
  pushDispatch=browserPush.process().catch(()=>console.error(JSON.stringify({operation:'browser_push'}))).finally(()=>{pushDispatch=undefined;});
}
const pushDispatcher=setInterval(flushPush,3000);
pushDispatcher.unref();
const cleanup = setInterval(() => {
  if(identity)void refreshAdvice(db).catch(()=>console.error('Route advice refresh failed'));
  if(identity)void aggregateTraffic(db).catch(()=>console.error('Traffic aggregation failed'));
  if(identity)void db.query("DELETE FROM community_chat WHERE created_at<now()-interval '30 days'").catch(()=>console.error(JSON.stringify({operation:'expire_community_chat'})));
  if(identity)void expireRideAlerts(db).catch(()=>console.error(JSON.stringify({operation:'expire_ride_alerts'})));
  void db.query("DELETE FROM managed_trip_location WHERE received_at < clock_timestamp()-interval '90 seconds'")
    .catch(() => console.error(JSON.stringify({ operation: 'delete_expired_trip_locations' })));
  void db.query("DELETE FROM traffic_observations WHERE observed_at < clock_timestamp()-interval '30 minutes'")
    .catch(() => console.error(JSON.stringify({operation:'delete_expired_traffic_observations'})));
  void db.query('DELETE FROM route_cache WHERE expires_at < clock_timestamp()')
    .catch(() => { /* route_cache migration 028 may not be applied yet on zero-downtime deploys. */ });
}, 60000);
cleanup.unref();
flushOutbox();
scheduleWelcomeEmails();
flushPush();
const rehearsalDay = process.env.GEOAPIFY_REHEARSAL_UTC_DAY;
const geoapifyRehearsal = identity && roads && rehearsalDay && config.geoFallbackKeys.length===3 &&
  config.geoBudget.daily===10000 && config.geoBudget.primaryDaily===2990
  ? rehearseGeoapify(db,roads,rehearsalDay,()=>closing)
    .catch(()=>console.error(JSON.stringify({operation:'geoapify_rehearsal',event:'failed'})))
  : undefined;
if (rehearsalDay && !geoapifyRehearsal) console.error(JSON.stringify({operation:'geoapify_rehearsal',event:'blocked_configuration'}));
async function close() {
  if (closing) return;
  closing = true;
  clearInterval(dispatcher);
  clearTimeout(emailTimer);
  clearInterval(pushDispatcher);
  clearInterval(cleanup);
  await app.close();
  await dispatch;
  await emailDispatch;
  await pushDispatch;
  await geoapifyRehearsal;
  await db.close();
  if (process.connected) process.disconnect();
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void close());
if (process.send) {
  process.once('disconnect', () => void close());
  process.on('message', message => { if (message === 'shutdown') void close(); });
}
