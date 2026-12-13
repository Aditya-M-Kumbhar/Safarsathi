import { existsSync, readFileSync } from 'node:fs';

const text = readFileSync(new URL('../docs/requirements.csv', import.meta.url), 'utf8').replace(/^\uFEFF/, '');
const entries = text.trim().split(/\r?\n/).slice(1).map(line => line.split(','));
const required = ['AUTH:2', 'COM:3', 'INV:2', 'GEO:2', 'MATCH:15', 'BOOK:4', 'PRICE:1',
  'TRACK:2', 'ETA:1', 'SAFE:2', 'UX:1', 'OPS:4'].flatMap(value => {
  const [prefix, count] = value.split(':');
  return Array.from({ length: Number(count) }, (_, i) => prefix + '-' + String(i + 1).padStart(3, '0'));
});
const ids = new Set(entries.map(entry => entry[0]));
if (ids.size !== entries.length || required.some(id => !ids.has(id))) throw new Error('Duplicate or missing mandatory requirement.');
for (const [id, requirement, code, test, command, result, evidence] of entries) {
  if (!requirement || !['pending', 'partial', 'implemented', 'verified', 'field_verified'].includes(result)) throw new Error('Invalid requirement ' + id);
  if (['verified', 'field_verified'].includes(result) && (!code || !test || !command || !evidence || !existsSync(code) || !existsSync(test)))
    throw new Error('Missing verification evidence for ' + id);
}
console.log(`Validated ${entries.length} requirements.`);
if (!process.argv.includes('--ledger-only')) {
  const open = entries.filter(entry => !['verified', 'field_verified'].includes(entry[5]));
  if (open.length) {
    console.error('Release blocked by outstanding requirements: ' + open.map(entry => entry[0]).join(', '));
    process.exitCode = 1;
  }
}
