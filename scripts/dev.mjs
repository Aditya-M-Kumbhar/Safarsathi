import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const backend = spawn(process.execPath, ['--import', 'tsx', 'apps/api/main.ts'], {
  stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  env: { ...process.env, PUBLIC_APP_URL: 'http://127.0.0.1:5173', PORT: '4310' }
});
const backendExit = once(backend, 'exit');
let frontend;
let stopping = false;

function stop() {
  if (stopping) return;
  stopping = true;
  frontend?.kill();
  if (backend.connected) backend.send('shutdown', () => {});
}

async function ready() {
  for (let attempt = 0; attempt < 80 && !stopping; attempt++) {
    try {
      const response = await fetch('http://127.0.0.1:4310/api/v1/ready', { signal: AbortSignal.timeout(250) });
      if (response.ok) return true;
    } catch { /* The development database may still be starting. */ }
    await delay(250);
  }
  return false;
}

process.once('SIGINT', stop);
process.once('SIGTERM', stop);
try {
  const started = await Promise.race([ready(), backendExit.then(() => false)]);
  if (!started || stopping) {
    if (!stopping) {
      console.error('The Safar Sathi API did not become ready.');
      process.exitCode = 1;
    }
  } else {
    const vite = fileURLToPath(new URL('./bin/vite.js', import.meta.resolve('vite/package.json')));
    frontend = spawn(process.execPath, [vite, 'apps/web'], { stdio: 'inherit' });
    const [code] = await Promise.race([backendExit, once(frontend, 'exit')]);
    process.exitCode = code ?? 0;
  }
} finally {
  stop();
  await backendExit;
}
