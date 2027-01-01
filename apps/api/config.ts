import { pathToFileURL } from 'node:url';

const defaultMap = 'https://tiles.openfreemap.org/styles/liberty';
export const defaultGeoBudget = { daily: 2400, guestDaily: 1600, primaryDaily: 2990 };

function creditLimit(env: NodeJS.ProcessEnv, key: string, fallback: number) {
  const value = env[key];
  if (value === undefined || value === '') return fallback;
  const limit = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(limit) || limit < 1 || limit > 10000000)
    throw new Error(key + ' must be a whole number between 1 and 10000000.');
  return limit;
}

function httpsUrl(value: string, label: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash)
    throw new Error(label + ' must be an HTTPS URL.');
  return url;
}

export function requireVerifiedDatabaseUrl(value: string) {
  const database = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(database.protocol) ||
      database.searchParams.get('sslmode') !== 'verify-full' ||
      database.searchParams.get('uselibpqcompat') === 'true')
    throw new Error('Managed database connections require verified TLS (sslmode=verify-full).');
}

// The existing Android package and shared links keep using the established Render hostname.
export function legacySiteRedirect(origin:string,host:string|undefined,path:string,requestUrl:string) {
  if(origin!=='https://ridensync.in'||host?.toLowerCase()!=='safar-sathi-iqtm.onrender.com')return undefined;
  if(path.includes('.')||path==='/api'||(path.startsWith('/api/')&&path!=='/api/v1/auth/google/start'))return undefined;
  if(!/^\/(?![/\\])/.test(requestUrl))return undefined;
  const target=new URL(requestUrl,origin);
  return target.origin===origin?target.href:undefined;
}

export function configuration(env: NodeJS.ProcessEnv = process.env) {
  const mode = env.APP_ENV || 'development';
  if (mode !== 'development' && mode !== 'pilot' && mode !== 'production') throw new Error('Unknown APP_ENV.');
  const fixture = mode === 'development';
  const port = Number(env.PORT || 4310);
  const trustProxyHops = Number(env.TRUST_PROXY_HOPS || 0);
  if (!Number.isInteger(trustProxyHops) || trustProxyHops < 0 || trustProxyHops > 1)
    throw new Error('TRUST_PROXY_HOPS must be 0 or 1.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid TCP port.');
  if (fixture && env.NODE_ENV === 'production') throw new Error('Fixture identity is disabled in production.');
  if (env.PAYMENTS_ENABLED && !['true','false'].includes(env.PAYMENTS_ENABLED)) throw new Error('PAYMENTS_ENABLED must be true or false.');
  const paymentKeys = { keyId:env.RAZORPAY_KEY_ID, keySecret:env.RAZORPAY_KEY_SECRET, webhookSecret:env.RAZORPAY_WEBHOOK_SECRET };
  const payments = !fixture && paymentKeys.keyId && paymentKeys.keySecret && paymentKeys.webhookSecret
    ? { keyId:paymentKeys.keyId, keySecret:paymentKeys.keySecret, webhookSecret:paymentKeys.webhookSecret } : null;
  const paymentsEnabled = env.PAYMENTS_ENABLED === 'true';
  const email = !fixture && env.BREVO_API_KEY && env.EMAIL_FROM
    ? {apiKey:env.BREVO_API_KEY,from:env.EMAIL_FROM,name:env.EMAIL_FROM_NAME||'RideNSync'} : null;
  if (paymentsEnabled && (!payments || !payments.keyId.startsWith('rzp_live_'))) throw new Error('Enabling payments requires live Razorpay keys and a webhook secret.');
  const origin = new URL(env.PUBLIC_APP_URL || `http://localhost:${port}`);
  if (origin.href !== origin.origin + '/') throw new Error('PUBLIC_APP_URL must be an exact origin.');
  if (fixture && (!['localhost','127.0.0.1'].includes(origin.hostname) || !['http:','https:'].includes(origin.protocol)))
    throw new Error('Fixture profiles require a loopback origin.');
  const geoKey = env.GEOAPIFY_API_KEY?.trim() || undefined;
  const geoFallbackKeys = [...new Set([
    env.GEOAPIFY_FALLBACK_API_KEY,
    env.GEOAPIFY_FALLBACK_API_KEY_2,
    env.GEOAPIFY_FALLBACK_API_KEY_3,
  ].map(value => value?.trim()).filter((value): value is string => Boolean(value) && value !== geoKey))];
  const keyCount = 1 + geoFallbackKeys.length;
  const primaryDaily = creditLimit(env, 'GEOAPIFY_PRIMARY_DAILY_CREDITS', defaultGeoBudget.primaryDaily);
  const geoBudget = {
    daily: creditLimit(env, 'GEOAPIFY_DAILY_CREDITS', geoFallbackKeys.length ? primaryDaily * keyCount : defaultGeoBudget.daily),
    guestDaily: creditLimit(env, 'GEOAPIFY_GUEST_DAILY_CREDITS', geoFallbackKeys.length ? defaultGeoBudget.guestDaily * keyCount : defaultGeoBudget.guestDaily),
    primaryDaily,
  };
  if (geoBudget.guestDaily >= geoBudget.daily)
    throw new Error('GEOAPIFY_GUEST_DAILY_CREDITS must leave credits for signed-in routing.');

  const valhalla=env.VALHALLA_URL?new URL(env.VALHALLA_URL):undefined;
  if(valhalla&&(!['http:','https:'].includes(valhalla.protocol)||valhalla.username||valhalla.password||valhalla.search||valhalla.hash||!env.VALHALLA_GRAPH_VERSION||!/^[a-zA-Z0-9._-]{1,50}$/.test(env.VALHALLA_GRAPH_VERSION)))
    throw new Error('VALHALLA_URL requires a valid service URL and VALHALLA_GRAPH_VERSION.');
  const trafficGraph=valhalla?{url:valhalla.href.endsWith('/')?valhalla.href:valhalla.href+'/',graph:env.VALHALLA_GRAPH_VERSION!}:undefined;
  const routingProvider = (env.ROUTING_PROVIDER || 'geoapify') as 'geoapify' | 'google' | 'valhalla';
  if (!['geoapify', 'google', 'valhalla'].includes(routingProvider)) {
    throw new Error('ROUTING_PROVIDER must be geoapify, google or valhalla.');
  }
  if (env.GOOGLE_ROUTES_TRAFFIC && !['true', 'false'].includes(env.GOOGLE_ROUTES_TRAFFIC)) {
    throw new Error('GOOGLE_ROUTES_TRAFFIC must be true or false.');
  }
  const googleRoutes = env.GOOGLE_ROUTES_API_KEY
    ? { apiKey: env.GOOGLE_ROUTES_API_KEY, trafficAware: env.GOOGLE_ROUTES_TRAFFIC === 'true' }
    : undefined;
  const valhallaRoutingRaw = env.VALHALLA_ROUTING_URL ? new URL(env.VALHALLA_ROUTING_URL) : undefined;
  if (valhallaRoutingRaw && (!['http:', 'https:'].includes(valhallaRoutingRaw.protocol) || valhallaRoutingRaw.username || valhallaRoutingRaw.password || valhallaRoutingRaw.search || valhallaRoutingRaw.hash)) {
    throw new Error('VALHALLA_ROUTING_URL must be a valid HTTP or HTTPS URL.');
  }
  const valhallaRoutingUrl = valhallaRoutingRaw
    ? (valhallaRoutingRaw.href.endsWith('/') ? valhallaRoutingRaw.href : valhallaRoutingRaw.href + '/')
    : undefined;
  const base = { mode, port, trustProxyHops, origin: origin.origin, host: env.HOST || '127.0.0.1',
    databaseUrl: env.DATABASE_URL, dataDir: env.LOCAL_DATA_DIR || '.safar-data',
    mapStyle: httpsUrl(env.MAP_STYLE_URL || defaultMap, 'MAP_STYLE_URL').href,
    geoKey, geoFallbackKeys, geoBudget, trafficGraph,
    routingProvider, googleRoutes, valhallaRoutingUrl,
    payments,paymentsEnabled,email };
  if (fixture) return { ...base, identity: null };

  function required(key: string) {
    const value = env[key];
    if (!value) throw new Error(key + ' is required in a managed profile.');
    return value;
  }
  httpsUrl(origin.href, 'PUBLIC_APP_URL');
  requireVerifiedDatabaseUrl(required('DATABASE_URL'));
  const supabase = httpsUrl(required('SUPABASE_URL'), 'SUPABASE_URL');
  if (supabase.href !== supabase.origin + '/') throw new Error('SUPABASE_URL must contain only the project origin.');
  const publishableKey = required('SUPABASE_PUBLISHABLE_KEY');
  if (!publishableKey.startsWith('sb_publishable_')) throw new Error('Use a Supabase publishable key.');
  const keys = ['SESSION_ENCRYPTION_KEY','INVITE_HMAC_KEY','CSRF_SECRET'].map(required);
  if (new Set(keys).size !== keys.length || keys.some(key => !/^[\da-f]{64}$/i.test(key))) {
    throw new Error('Configure three distinct 32-byte hexadecimal secrets.');
  }
  if (!geoKey) throw new Error('GEOAPIFY_API_KEY is required in a managed profile.');
  return { ...base, geoKey, identity: {
    url: supabase.origin, publishableKey, encryptionKey: keys[0], inviteKey: keys[1], csrfKey: keys[2],
  }, emailBackfill:env.SUPABASE_SECRET_KEY?.startsWith('sb_secret_')?{url:supabase.origin,secret:env.SUPABASE_SECRET_KEY}:undefined };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const settings = configuration();
  console.log(`Configuration valid for ${settings.mode}.`);
}
