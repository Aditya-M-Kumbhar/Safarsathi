import { spawn } from 'node:child_process';
import { once } from 'node:events';

const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error('Run using pnpm dev.');
const launch = (args, env) => spawn(process.execPath, [pnpm, 'exec', ...args], {
  stdio: 'inherit', env: { ...process.env, ...env }
});
const children = [
  launch(['tsx', 'apps/api/main.ts'], { PUBLIC_APP_URL: 'http://127.0.0.1:5173', PORT: '4310' }),
  launch(['vite', 'apps/web'])
];
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
const result = await Promise.race(children.map(child => once(child, 'exit')));
stop();
process.exitCode = result[0] ?? 0;
