import { pathToFileURL } from 'node:url';

export function configuration() {
  const mode = process.env.APP_ENV || 'development';
  const port = Number(process.env.PORT || 4310);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid TCP port.');
  if (mode !== 'development' || process.env.NODE_ENV === 'production') {
    throw new Error('Real trips are disabled. Managed identity, provider validation and release-policy enforcement are required.');
  }
  const origin = new URL(process.env.PUBLIC_APP_URL || `http://localhost:${port}`);
  if (!['http:', 'https:'].includes(origin.protocol) || !['localhost', '127.0.0.1'].includes(origin.hostname)
      || origin.href !== origin.origin + '/') throw new Error('The fixture app requires a loopback origin.');
  return { port, origin: origin.origin, host: process.env.HOST || '127.0.0.1',
    databaseUrl: process.env.DATABASE_URL,
    dataDir: process.env.LOCAL_DATA_DIR || '.safar-data',
    mapStyle: 'https://tiles.openfreemap.org/styles/liberty' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  configuration();
  console.log('Local fixture configuration valid.');
}
