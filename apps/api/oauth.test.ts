import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { migrate, openDatabase, type Database } from './db.ts';
import { ManagedIdentity, returnPath, rideAlertOnboardingPath } from './oauth.ts';
import { configuration, legacySiteRedirect } from './config.ts';
import { policyConsentVersion } from '../../packages/contracts/policies.ts';

let db: Database;
before(async () => { db = await openDatabase(); await migrate(db); });
after(async () => { await db?.close(); });

test('rejects production fixture profiles, bad database TLS and off-domain redirects', () => {
  assert.throws(() => configuration({ NODE_ENV: 'production' }), /Fixture identity/);
  assert.throws(() => configuration({ APP_ENV: 'pilot', PUBLIC_APP_URL: 'https://pilot.example', DATABASE_URL: 'postgres://db/test?sslmode=require' }), /verified TLS/);
  assert.equal(returnPath('/my-rides?state=upcoming'), '/my-rides?state=upcoming');
  assert.equal(returnPath(undefined), '/');
  assert.equal(rideAlertOnboardingPath('/my-rides?state=upcoming#trip'),'/my-rides?state=upcoming&rideAlerts=setup#trip');
  assert.equal(rideAlertOnboardingPath('//other.example/'),'/profile?rideAlerts=setup');
  for (const value of ['//other.example/', '/\\other.example/', '/api/v1/auth/logout', 'https://other.example']) assert.equal(returnPath(value), '/profile');
});

test('the new branded origin preserves legacy website links and excludes API and app association paths',()=>{
  const old='safar-sathi-iqtm.onrender.com',origin='https://ridensync.in';
  assert.equal(legacySiteRedirect(origin,old,'/trip/example','/trip/example?ref=old'),'https://ridensync.in/trip/example?ref=old');
  assert.equal(legacySiteRedirect(origin,old,'/api/v1/auth/google/start','/api/v1/auth/google/start?next=%2Fprofile'),'https://ridensync.in/api/v1/auth/google/start?next=%2Fprofile');
  for(const path of ['/api/v1/ready','/api/v1/auth/callback','/.well-known/assetlinks.json','/assets/index.js','//external.test','/\\external.test'])assert.equal(legacySiteRedirect(origin,old,path,path),undefined);
  assert.equal(legacySiteRedirect('https://'+old,old,'/','/'),undefined);
  assert.equal(legacySiteRedirect(origin,'different.example','/','/'),undefined);
});

test('PKCE is bound to one browser and one attempt; sessions rotate, enforce account state, and revoke', async () => {
  const host = 'https://provider.example';
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const jwk = { ...await exportJWK(publicKey), kid: 'key-1', alg: 'ES256' };
  const identityId = randomUUID();
  const sessionId = randomUUID();
  const signed = (audience = 'authenticated', aal = 'aal1') => new SignJWT({ role: 'authenticated', session_id: sessionId, aal })
    .setProtectedHeader({ alg: 'ES256', kid: 'key-1' }).setSubject(identityId).setIssuer(host + '/auth/v1')
    .setAudience(audience).setIssuedAt().setExpirationTime('10m').sign(privateKey);
  let challenge = '';
  let exchanges = 0;
  let refreshes = 0;
  let invalidAudience = false;
  let enrolled = false;
  const factorId = randomUUID();
  const challengeId = randomUUID();
  const provider: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/jwks.json')) return Response.json({ keys: [jwk] });
    if (url.pathname.endsWith('/user')) return Response.json({ id: identityId, user_metadata: { full_name: 'Test Account' },
      factors: enrolled ? [{ id: factorId, status: 'unverified', factor_type: 'totp' }] : [] });
    if (url.pathname.endsWith('/factors')) {
      enrolled = true;
      return Response.json({ totp: { secret: 'JBSWY3DPEHPK3PXP' } });
    }
    if (url.pathname.endsWith('/challenge')) return Response.json({ id: challengeId });
    if (url.pathname.endsWith('/verify')) {
      assert.deepEqual(JSON.parse(String(options?.body)), { challenge_id: challengeId, code: '123456' });
      return Response.json({ access_token: await signed('authenticated', 'aal2'), refresh_token: 'test-mfa-rotated' });
    }
    if (url.pathname.endsWith('/logout')) return new Response(null, { status: 204 });
    const grant = url.searchParams.get('grant_type');
    if (grant === 'pkce') {
      exchanges++;
      const body = JSON.parse(String(options?.body));
      assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'), challenge);
      return Response.json({ access_token: await signed(invalidAudience ? 'other' : undefined), refresh_token: 'test-refresh-first' });
    }
    if (grant === 'refresh_token') {
      refreshes++;
      assert.deepEqual(JSON.parse(String(options?.body)), { refresh_token: 'test-refresh-first' });
      return Response.json({ access_token: await signed(), refresh_token: 'test-refresh-rotated' });
    }
    return new Response(null, { status: 404 });
  };
  const auth = new ManagedIdentity(db, { url: host, publishableKey: 'test-publishable-key',
    encryptionKey: randomBytes(32).toString('hex'), csrfKey: randomBytes(32).toString('hex') }, 'https://app.example', provider);
  await assert.rejects(auth.start('/find'), { code: 'CONSENT_REQUIRED' });
  await assert.rejects(auth.start('/find', 'old-version'), { code: 'CONSENT_REQUIRED' });
  assert.equal((await db.query('SELECT id FROM login_attempts')).rows.length, 0);
  async function begin() {
    const attempt = await auth.start('/find?from=home', policyConsentVersion);
    const url = new URL(attempt.url);
    challenge = url.searchParams.get('code_challenge')!;
    assert.equal(url.searchParams.get('code_challenge_method'), 's256');
    assert.equal(url.searchParams.get('redirect_to'), 'https://app.example/api/v1/auth/callback');
    return attempt.cookie;
  }
  const pending = await begin();
  await assert.rejects(auth.finish('test-code-value', 'wrong-browser'), { status: 401 });
  assert.equal(exchanges, 0);
  const result = await auth.finish('test-code-value', pending);
  assert.equal(result.destination, '/find?from=home');
  assert.ok(auth.acceptsCsrf(result.session, auth.csrf(result.session)));
  assert.equal(auth.acceptsCsrf(result.session, auth.csrf(randomBytes(32).toString('base64url'))), false);
  await assert.rejects(auth.finish('test-code-value', pending), { status: 401 });
  assert.equal(exchanges, 1);
  assert.equal((await auth.actor(result.session))?.id, identityId);
  const acceptance = (await db.query("SELECT actor_id,reason FROM operational_audit WHERE action='policy_consent' AND actor_id=$1", [identityId])).rows;
  assert.deepEqual(acceptance, [{ actor_id: identityId, reason: policyConsentVersion }]);
  const stored = (await db.query('SELECT id,tokens FROM web_sessions')).rows[0];
  assert.notEqual(stored.id, result.session);
  assert.doesNotMatch(String(stored.tokens), /test-refresh-first/);

  await db.query('UPDATE web_sessions SET access_expires=clock_timestamp()');
  const simultaneous = await Promise.all([auth.actor(result.session), auth.actor(result.session)]);
  assert.equal(simultaneous.filter(actor => actor?.id === identityId).length, 2);
  assert.equal(refreshes, 1);
  assert.equal((await auth.enroll(result.session)).secret, 'JBSWY3DPEHPK3PXP');
  const elevated = await auth.verifyFactor(result.session, '123456');
  assert.equal(await auth.actor(result.session), null);
  assert.equal((await auth.actor(elevated.session))?.assurance, 'aal2');
  await db.query("UPDATE managed_accounts SET state='suspended'");
  assert.equal(await auth.actor(elevated.session), null);
  await db.query("UPDATE managed_accounts SET state='active'");
  await auth.logout(elevated.session);
  assert.equal(await auth.actor(elevated.session), null);

  invalidAudience = true;
  const other = await begin();
  await assert.rejects(auth.finish('test-code-value', other), { status: 401 });
  assert.equal((await db.query('SELECT * FROM web_sessions')).rows.length, 0);
  assert.equal((await db.query("SELECT id FROM operational_audit WHERE action='policy_consent' AND actor_id=$1", [identityId])).rows.length, 1);
});
