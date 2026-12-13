import 'reflect-metadata';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Controller, Get, Post, Module, Req, Res } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import express, { type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { configuration } from './config.ts';
import { openDatabase, migrate } from './db.ts';
import { Market, DomainError } from './market.ts';
import { driver, passenger, places } from '../../packages/test-fixtures/index.ts';

const config = configuration();
const db = await openDatabase(config.databaseUrl, config.dataDir);
await migrate(db);
await mkdir(config.dataDir, { recursive: true });
const keyPath = resolve(config.dataDir, 'local.key');
try { await writeFile(keyPath, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }); }
catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
const key = await readFile(keyPath, 'utf8');
const market = new Market(db, key);
await market.seed();

function sign(contents: string) { return createHmac('sha256', key).update('session:' + contents).digest('hex'); }
function session(req: Request) {
  const cookie = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith('safar_local='))?.slice(12);
  const parsed = cookie?.match(/^([\da-f-]{36})\.(\d+)\.([\da-f]{64})$/);
  if (!parsed) return undefined;
  const [, id, expiry, signature] = parsed;
  if (Number(expiry) <= Date.now() || !timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(sign(id + '.' + expiry), 'hex'))) return undefined;
  return id;
}
async function actor(req: Request) {
  const id = session(req);
  if (!id) throw new DomainError(401, 'SIGN_IN_REQUIRED', 'Choose a local fixture profile to continue.');
  return market.actor(id);
}
const cookies = { httpOnly: true, sameSite: 'strict' as const, secure: config.origin.startsWith('https:'), path: '/' };
async function handle(res: Response, run: () => Promise<unknown> | unknown) {
  const correlationId = randomUUID();
  res.set('Cache-Control', 'no-store').set('X-Request-Id', correlationId);
  try { res.json(await run()); }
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

@Controller('api/v1')
class Api {
  @Get('health') health(@Res() res: Response) { return handle(res, () => ({ ready: true, mode: 'development' })); }
  @Get('ready') ready(@Res() res: Response) {
    return handle(res, async () => { await db.query('SELECT 1'); return { ready: true }; });
  }
  @Get('bootstrap') bootstrap(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => ({ mode: 'development', mapStyle: config.mapStyle, places,
      actor: session(req) ? await market.actor(session(req)!) : null, communities: await market.communities(session(req)) }));
  }
  @Post('auth/local') login(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => {
      const { profile } = z.object({ profile: z.enum(['passenger', 'driver']) }).strict().parse(req.body);
      const user = await market.actor(profile === 'driver' ? driver : passenger);
      const maxAge = 8 * 3600000;
      const contents = user.id + '.' + (Date.now() + maxAge);
      res.cookie('safar_local', contents + '.' + sign(contents), { ...cookies, maxAge });
      return user;
    });
  }
  @Post('auth/logout') logout(@Res() res: Response) {
    return handle(res, () => { res.clearCookie('safar_local', cookies); return { ok: true }; });
  }
  @Get('me/rides') mine(@Req() req: Request, @Res() res: Response) { return handle(res, async () => market.mine((await actor(req)).id)); }
  @Get('rides/:id') ride(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => market.viewRide((await actor(req)).id, z.uuid().parse(req.params.id)));
  }
  @Get('communities/:id/members') members(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => market.members((await actor(req)).id, z.uuid().parse(req.params.id)));
  }
  @Get('communities/:id/invites') invitations(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => market.invitations((await actor(req)).id, z.uuid().parse(req.params.id)));
  }
  @Get('bookings/:id') booking(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => market.booking((await actor(req)).id, z.uuid().parse(req.params.id)));
  }
  @Post('search') search(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => market.search((await actor(req)).id, req.body));
  }
  @Post('routes/preview') preview(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => { await actor(req); return market.preview(req.body); });
  }
  @Post('invites/preview') invite(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => { await actor(req); return market.previewInvite(req.body); });
  }
  @Post('commands/:domain/:action') command(@Req() req: Request, @Res() res: Response) {
    return handle(res, async () => market.command(await actor(req), z.uuid().parse(req.get('Idempotency-Key')),
      req.params.domain + '/' + req.params.action, req.body));
  }
}

@Module({ controllers: [Api] })
class AppModule {}

const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'], bodyParser: false });
const server = app.getHttpAdapter().getInstance() as express.Express;
server.disable('x-powered-by');
server.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff').set('Referrer-Policy', 'no-referrer').set('X-Frame-Options', 'DENY');
  if (req.method === 'POST' && req.path.startsWith('/api/')) {
    const origin = req.get('Origin');
    const forwarded = req.get('Host');
    const localDirect = ['localhost:' + config.port, '127.0.0.1:' + config.port].includes(forwarded || '');
    const directOrigin = 'http://' + forwarded;
    if (!origin || (origin !== config.origin && !(localDirect && origin === directOrigin))) {
      res.status(403).json({ code: 'ORIGIN_REJECTED', message: 'This request must come from the SafarSathi app.' });
      return;
    }
    if (!req.is('application/json')) {
      res.status(415).json({ code: 'UNSUPPORTED_CONTENT_TYPE', message: 'Send this request as JSON.' });
      return;
    }
  }
  next();
});
server.use(express.json({ limit: '24kb' }));
server.use((error: Error & { status?: number }, _req: Request, res: Response, next: NextFunction) => {
  if (!error.status) return next(error);
  res.status(error.status).json({ code: 'INVALID_BODY', message: 'The request body is malformed or too large.' });
});
const staticRoot = resolve('apps/web/dist');
server.use(express.static(staticRoot, { index: false, fallthrough: true }));
server.use(async (req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api/') || req.path === '/api' || req.path.includes('.') || !req.accepts('html')) return next();
  res.sendFile(resolve(staticRoot, 'index.html'), error => { if (error) next(); });
});
await app.init();
await app.listen(config.port, config.host);
console.log(`SafarSathi local API listening on ${config.host}:${config.port}`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, async () => {
  await app.close();
  await db.close();
});
