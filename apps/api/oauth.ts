import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';
import { z } from 'zod';
import type { Actor } from '../../packages/contracts/index.ts';
import { policyConsentVersion } from '../../packages/contracts/policies.ts';
import { ownerEmail, verifiedGoogleOwner } from './owners.ts';
import type { Database } from './db.ts';
import { DomainError } from './market.ts';
import { confirmedEmail, recordEmailContact } from './email-contacts.ts';

const tokenPair = z.object({ access_token: z.string().max(18000), refresh_token: z.string().min(1).max(2000) });
const user = z.object({ id: z.uuid(), email: z.string().nullable().optional(), email_confirmed_at: z.string().nullable().optional(),
  identities: z.array(z.object({ provider: z.string(), identity_data: z.object({ email: z.unknown().optional(), email_verified: z.unknown().optional() }).nullable().optional() })).nullable().optional(),
  user_metadata: z.object({ full_name: z.string().optional(), name: z.string().optional() }).optional(),
  factors: z.array(z.object({ id: z.uuid(), status: z.string(), factor_type: z.string() })).optional() });
const idShape = /^[A-Za-z0-9_-]{43}$/;
const randomId = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

type Settings = { url: string; publishableKey: string; encryptionKey: string; csrfKey: string };
type Proof = { subject: string; expires: number; session: string; assurance: 'aal1' | 'aal2'; email?: string };
type Session = Record<string, unknown> & { account_id: string; tokens: string; access_expires: Date };

export function returnPath(raw: unknown) {
  if (raw === undefined || raw === null || raw === '') return '/';
  if (typeof raw !== 'string' || raw.length > 600 || !raw.startsWith('/') || /[\u0000-\u0020\u007f\\]/.test(raw)) return '/profile';
  const root = new URL('https://app.invalid/');
  const target = new URL(raw, root);
  if (target.origin !== root.origin || target.pathname.startsWith('/api/')) return '/profile';
  return target.pathname + target.search + target.hash;
}

export function rideAlertOnboardingPath(destination:string) {
  const target=new URL(returnPath(destination),'https://app.invalid');
  target.searchParams.set('rideAlerts','setup');
  return target.pathname+target.search+target.hash;
}

function authFailure() { return new DomainError(401, 'SIGN_IN_REQUIRED', 'Sign in again to continue.'); }
function unavailable() { return new DomainError(503, 'IDENTITY_UNAVAILABLE', 'Sign-in is temporarily unavailable.'); }

export class ManagedIdentity {
  private readonly issuer: string;
  private readonly validateToken: (token: string) => Promise<Proof>;
  constructor(private readonly db: Database, private readonly settings: Settings, private readonly origin: string,
    private readonly request = fetch) {
    this.issuer = settings.url + '/auth/v1';
    const keys = createRemoteJWKSet(new URL(this.issuer + '/.well-known/jwks.json'), { timeoutDuration: 2500, [customFetch]: request });
    this.validateToken = async token => {
      const { payload } = await jwtVerify(token, keys, {
        issuer: this.issuer, audience: 'authenticated', algorithms: ['ES256', 'RS256'],
        requiredClaims: ['sub','exp','iat','session_id'], clockTolerance: 5,
      });
      if (!z.uuid().safeParse(payload.sub).success || !z.uuid().safeParse(payload.session_id).success || payload.role !== 'authenticated')
        throw authFailure();
      return { subject: payload.sub!, expires: payload.exp!, session: String(payload.session_id), email: typeof payload.email === 'string' ? payload.email.toLowerCase() : undefined,
        assurance: payload.aal === 'aal2' ? 'aal2' : 'aal1' };
    };
  }

  private signAttempt(attempt: string) {
    return createHmac('sha256', Buffer.from(this.settings.csrfKey, 'hex')).update('oauth-state:' + policyConsentVersion + ':' + attempt).digest('hex');
  }

  csrf(session?: string) {
    if (!session || !idShape.test(session)) return undefined;
    return createHmac('sha256', Buffer.from(this.settings.csrfKey, 'hex')).update('web-request:' + session).digest('hex');
  }

  acceptsCsrf(session?: string, supplied?: string) {
    const expected = this.csrf(session);
    return Boolean(expected && supplied && /^[\da-f]{64}$/.test(supplied) &&
      timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(supplied, 'hex')));
  }

  private seal(value: string, context: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(this.settings.encryptionKey, 'hex'), iv);
    cipher.setAAD(Buffer.from(context));
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
  }

  private open(sealed: string, context: string) {
    const [version, iv, tag, ciphertext] = sealed.split('.');
    if (version !== 'v1' || !iv || !tag || !ciphertext) throw authFailure();
    const cipher = createDecipheriv('aes-256-gcm', Buffer.from(this.settings.encryptionKey, 'hex'), Buffer.from(iv, 'base64url'));
    cipher.setAAD(Buffer.from(context));
    cipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([cipher.update(Buffer.from(ciphertext, 'base64url')), cipher.final()]).toString('utf8');
  }

  async start(destination: unknown, consent?: unknown) {
    if (consent !== policyConsentVersion) throw new DomainError(400, 'CONSENT_REQUIRED', 'Accept the Terms of Service and read the Privacy Policy before signing in.');
    const attempt = randomId();
    const verifier = randomId();
    const id = digest(attempt);
    await this.db.transaction(async tx => {
      await tx.exec('DELETE FROM login_attempts WHERE expires <= clock_timestamp()');
      await tx.exec('DELETE FROM web_sessions WHERE expires <= clock_timestamp()');
      await tx.query('INSERT INTO login_attempts(id,verifier,destination) VALUES ($1,$2,$3)',
        [id, this.seal(verifier, 'pkce:' + id), returnPath(destination)]);
    });
    const callback = new URL('/api/v1/auth/callback', this.origin);
    const authorize = new URL(this.issuer + '/authorize');
    authorize.search = new URLSearchParams({
      provider: 'google', redirect_to: callback.href, code_challenge_method: 's256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    }).toString();
    return { url: authorize.href, cookie: attempt + '.' + this.signAttempt(attempt) };
  }

  private async upstream(path: string, method: 'GET' | 'POST' | 'DELETE', body?: object, access?: string) {
    let result: Response;
    try {
      result = await this.request(this.issuer + path, { method, redirect: 'error', signal: AbortSignal.timeout(3500),
        headers: { apikey: this.settings.publishableKey, 'Content-Type': 'application/json',
          ...(access ? { Authorization: 'Bearer ' + access } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch { throw unavailable(); }
    if (result.status === 429 || result.status >= 500) throw unavailable();
    if (!result.ok) throw authFailure();
    if (result.status === 204) return undefined;
    try { return await result.json() as unknown; } catch { throw unavailable(); }
  }

  private async proof(access: string) {
    try { return await this.validateToken(access); }
    catch (error) {
      if ((error as { code?: string }).code === 'ERR_JWKS_TIMEOUT' || error instanceof TypeError) throw unavailable();
      throw authFailure();
    }
  }

  async finish(code: unknown, cookie?: string) {
    const attempt = cookie?.split('.', 1)[0];
    if (!attempt || !idShape.test(attempt) || typeof code !== 'string' || !/^[A-Za-z0-9_-]{10,200}$/.test(code))
      throw authFailure();
    const expected = Buffer.from(attempt + '.' + this.signAttempt(attempt));
    const actual = Buffer.from(cookie ?? '');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw authFailure();

    const id = digest(attempt);
    const row = (await this.db.query<{ verifier: string; destination: string }>(
      'DELETE FROM login_attempts WHERE id=$1 AND expires>clock_timestamp() RETURNING verifier,destination', [id])).rows[0];
    if (!row) throw authFailure();
    const tokens = tokenPair.parse(await this.upstream('/token?grant_type=pkce', 'POST',
      { auth_code: code, code_verifier: this.open(row.verifier, 'pkce:' + id) }));
    const claims = await this.proof(tokens.access_token);
    const record = user.parse(await this.upstream('/user', 'GET', undefined, tokens.access_token));
    if (claims.subject !== record.id) throw authFailure();
    const verifiedOwner=verifiedGoogleOwner(record,claims.email);
    const name = (record.user_metadata?.full_name || record.user_metadata?.name || '').trim().slice(0, 70) || 'RideNSync member';
    const session = randomId();
    const sessionId = digest(session);
    const welcomeQueued=await this.db.transaction(async tx => {
      await tx.query('INSERT INTO people(id,name,verified) VALUES ($1,$2,false) ON CONFLICT (id) DO NOTHING', [record.id, name]);
      await tx.query('INSERT INTO managed_accounts(id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [record.id]);
      const account = (await tx.query('SELECT state FROM managed_accounts WHERE id=$1', [record.id])).rows[0];
      if (account.state !== 'active') throw authFailure();
      await tx.query('UPDATE managed_accounts SET owner_email=$2 WHERE id=$1', [record.id, verifiedOwner]);
      const email=claims.email && confirmedEmail(record,claims.email);
      const queued=email?await recordEmailContact(tx,record.id,email):false;
      await tx.query('INSERT INTO operational_audit(id,actor_id,action,subject_id,reason) VALUES ($1,$2,$3,$2,$4)',
        [randomUUID(), record.id, 'policy_consent', policyConsentVersion]);
      await tx.query('INSERT INTO web_sessions(id,account_id,tokens,access_expires) VALUES ($1,$2,$3,$4)',
        [sessionId, record.id, this.seal(JSON.stringify(tokens), 'session:' + sessionId), new Date(claims.expires * 1000)]);
      return queued;
    });
    return { session, destination: row.destination,welcomeQueued };
  }

  private tokens(row: Session, id: string) {
    return tokenPair.parse(JSON.parse(this.open(row.tokens, 'session:' + id)));
  }

  async actor(cookie?: string): Promise<Actor | null> {
    if (!cookie || !idShape.test(cookie)) return null;
    const id = digest(cookie);
    const live = "SELECT s.* FROM web_sessions s JOIN managed_accounts a ON a.id=s.account_id WHERE s.id=$1 AND s.expires>clock_timestamp() AND a.state='active'";
    let row = (await this.db.query<Session>(live, [id])).rows[0];
    if (!row) return null;
    try {
      if (row.access_expires.getTime() <= Date.now() + 15000) {
        row = await this.db.transaction(async tx => {
          const locked = (await tx.query<Session>(live + ' FOR UPDATE OF s', [id])).rows[0];
          if (!locked) throw authFailure();
          if (locked.access_expires.getTime() > Date.now() + 15000) return locked;
          const tokens = tokenPair.parse(await this.upstream('/token?grant_type=refresh_token', 'POST',
            { refresh_token: this.tokens(locked, id).refresh_token }));
          const claims = await this.proof(tokens.access_token);
          if (claims.subject !== locked.account_id) throw authFailure();
          const encrypted = this.seal(JSON.stringify(tokens), 'session:' + id);
          const expiry = new Date(claims.expires * 1000);
          await tx.query('UPDATE web_sessions SET tokens=$2,access_expires=$3 WHERE id=$1', [id, encrypted, expiry]);
          return { ...locked, tokens: encrypted, access_expires: expiry };
        });
      }
      const claims = await this.proof(this.tokens(row, id).access_token);
      if (claims.subject !== row.account_id) return null;
      const actor = (await this.db.query<Actor & { owner_email: string | null } & Record<string, unknown>>(`SELECT p.id,p.name,p.verified,a.owner_email FROM people p
        JOIN managed_accounts a ON a.id=p.id JOIN web_sessions s ON s.account_id=a.id
        WHERE p.id=$1 AND s.id=$2 AND s.expires>clock_timestamp() AND a.state='active'`, [row.account_id, id])).rows[0];
      return actor ? { id:actor.id, name:actor.name, verified:actor.verified, assurance: claims.assurance,
        owner: Boolean(actor.owner_email && ownerEmail(claims.email) === actor.owner_email) } : null;
    } catch (error) {
      if (!(error instanceof DomainError) || error.status !== 401) throw error;
      return null;
    }
  }

  async logout(cookie?: string) {
    if (!cookie || !idShape.test(cookie)) return;
    const id = digest(cookie);
    const row = await this.db.transaction(async tx=>{
      const removed=(await tx.query<Session>('DELETE FROM web_sessions WHERE id=$1 RETURNING *',[id])).rows[0];
      await tx.query('DELETE FROM browser_push_subscriptions WHERE session_id=$1',[id]);
      return removed;
    });
    if (row) {
      try { await this.upstream('/logout?scope=local', 'POST', undefined, this.tokens(row, id).access_token); }
      catch { /* The browser session has already been revoked. */ }
    }
  }

  async factors(cookie?: string) {
    const { access, account } = await this.mfaSession(cookie);
    const registered = user.parse(await this.upstream('/user', 'GET', undefined, access));
    return { verified: (registered.factors || []).some(item => item.factor_type === 'totp' && item.status === 'verified'),
      assurance: account.assurance };
  }

  async enroll(cookie?: string) {
    const { access } = await this.mfaSession(cookie);
    const registered = user.parse(await this.upstream('/user', 'GET', undefined, access));
    const factors = (registered.factors || []).filter(item => item.factor_type === 'totp');
    if (factors.some(item => item.status === 'verified')) {
      throw new DomainError(409, 'FACTOR_EXISTS', 'Use an authenticator you already set up.');
    }
    for (const factor of factors.filter(item => item.status === 'unverified').slice(0, 5))
      await this.upstream('/factors/' + factor.id, 'DELETE', undefined, access);
    const created = z.object({ totp: z.object({ secret: z.string().regex(/^[A-Z2-7=]{8,128}$/i) }) })
      .parse(await this.upstream('/factors', 'POST', { factor_type: 'totp', friendly_name: 'RideNSync' }, access));
    return { secret: created.totp.secret };
  }

  async verifyFactor(cookie: string | undefined, code: string) {
    const current = await this.mfaSession(cookie);
    const id = digest(cookie!);
    const registered = user.parse(await this.upstream('/user', 'GET', undefined, current.access));
    const factors = (registered.factors || []).filter(item => item.factor_type === 'totp');
    const factor = factors.find(item => item.status === 'verified') || factors.find(item => item.status === 'unverified');
    if (!factor) throw new DomainError(409, 'FACTOR_REQUIRED', 'Set up an authenticator first.');
    const challenge = z.object({ id: z.uuid() }).parse(await this.upstream('/factors/' + factor.id + '/challenge', 'POST', {}, current.access));
    let tokens;
    try {
      tokens = tokenPair.parse(await this.upstream('/factors/' + factor.id + '/verify', 'POST',
        { challenge_id: challenge.id, code }, current.access));
    } catch (error) {
      if (error instanceof DomainError && error.status === 401)
        throw new DomainError(400, 'INVALID_MFA_CODE', 'Check the code in your authenticator and try again.');
      throw error;
    }
    const claims = await this.proof(tokens.access_token);
    const previous = await this.proof(current.access);
    if (claims.assurance !== 'aal2' || claims.subject !== current.account.id || claims.session !== previous.session) throw authFailure();
    const session = randomId();
    const next = digest(session);
    const replaced = await this.db.transaction(async tx=>{
      const changed=(await tx.query<{ max_age: number }>(`UPDATE web_sessions SET id=$2,tokens=$3,access_expires=$4
      WHERE id=$1 AND tokens=$5 AND expires>clock_timestamp()
      RETURNING GREATEST(0, floor(extract(epoch FROM expires-clock_timestamp())*1000))::int AS max_age`,
      [id, next, this.seal(JSON.stringify(tokens), 'session:' + next), new Date(claims.expires * 1000), current.encrypted])).rows[0];
      if(changed)await tx.query('UPDATE browser_push_subscriptions SET session_id=$2 WHERE session_id=$1',[id,next]);
      return changed;
    });
    if (!replaced) throw authFailure();
    return { session, maxAge: replaced.max_age };
  }

  async documentSession(cookie?: string) { return this.mfaSession(cookie); }

  private async mfaSession(cookie?: string) {
    const account = await this.actor(cookie);
    if (!account || !cookie) throw authFailure();
    const id = digest(cookie);
    const row = (await this.db.query<Session>('SELECT * FROM web_sessions WHERE id=$1 AND expires>clock_timestamp()', [id])).rows[0];
    if (!row || row.account_id !== account.id) throw authFailure();
    return { account, access: this.tokens(row, id).access_token, encrypted: row.tokens };
  }
}
