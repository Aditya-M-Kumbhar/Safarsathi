import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { configuration } from './config.ts';
import { assertSchema, openDatabase, type Database } from './db.ts';
import { Geoapify } from './geoapify.ts';

type ManagedSettings = Extract<ReturnType<typeof configuration>, { identity: object }>;

export async function verifyDeployment(settings: ManagedSettings, db: Database, request = fetch) {
  await assertSchema(db);
  const current = (await db.query('SELECT profile FROM instance_mode WHERE singleton')).rows[0];
  if (current && current.profile !== settings.mode) throw new Error('The database belongs to another deployment profile.');
  const get = async (url: string, label: string, headers?: Record<string, string>) => {
    try {
      const response = await request(url, { headers, redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error('Request denied');
      return await response.json() as unknown;
    } catch { throw new Error(label + ' could not be verified. Check the service URL, access and credentials.'); }
  };
  const issuer = settings.identity.url + '/auth/v1';
  const status = z.object({ external: z.object({ google: z.literal(true) }) }).safeParse(
    await get(issuer + '/settings', 'Supabase Auth', { apikey: settings.identity.publishableKey }));
  if (!status.success) throw new Error('Enable the Google OAuth provider in Supabase.');
  const signing = z.object({ keys: z.array(z.object({ alg: z.string().optional(), kty: z.string(), crv: z.string().optional() })) })
    .safeParse(await get(issuer + '/.well-known/jwks.json', 'Supabase signing keys'));
  if (!signing.success || !signing.data.keys.some(key => (key.kty === 'EC' && key.crv === 'P-256') || (key.kty === 'RSA' && (!key.alg || key.alg === 'RS256'))))
    throw new Error('Configure an ES256 or RS256 Supabase JWT signing key.');
  const map = z.object({ version: z.literal(8), sources: z.record(z.string(), z.unknown()).refine(value => Object.keys(value).length > 0) })
    .safeParse(await get(settings.mapStyle, 'Street map style'));
  if (!map.success) throw new Error('Configure a MapLibre v8 street map style.');
  const geo = new Geoapify(db, settings.geoKey, request, settings.geoBudget, settings.geoFallbackKeys);
  if (!(await geo.autocomplete('deployment-check', 'Shaniwar Wada Pune')).length)
    throw new Error('Geoapify returned no Pune address suggestions.');
  const route = await geo.router('deployment-check').route([[73.85413,18.52114],[73.85592,18.53002]], 'drive');
  if (!route) throw new Error('Geoapify could not validate the Pune smoke-test route.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const settings = configuration();
    if (!settings.identity) throw new Error('Choose APP_ENV=pilot or APP_ENV=production for the provider preflight.');
    const db = await openDatabase(settings.databaseUrl);
    try { await verifyDeployment(settings, db); } finally { await db.close(); }
    console.log('Database, Google provider settings, signing keys, basemap, autocomplete and one Pune road response passed.');
    console.log('Complete real Google consent testing and the separate public ride release checks before launch.');
  } catch (error) {
    const issue = error as Error & { code?: string };
    // Connection error details can contain infrastructure identifiers. Print only authored diagnostics.
    console.error(issue.code ? 'A managed service or database rejected the preflight. Verify its credentials and configuration.' :
      issue instanceof Error ? issue.message : 'Managed deployment preflight failed.');
    process.exitCode = 1;
  }
}
