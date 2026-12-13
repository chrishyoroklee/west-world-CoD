// Fetches the one third-party asset the game needs: the "Xbot" character rig and its
// animations from the three.js examples (pinned to r187, checked against a known hash).
// It is downloaded rather than committed because it is not covered by this repository's licence.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const URL_ = 'https://raw.githubusercontent.com/mrdoob/three.js/r187/examples/models/gltf/Xbot.glb';
const SHA256 = '002f8d269de68e5dce3d25195caf390d1aa359bbfaae3fcf4c8dc78ec36c3ba5';
const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'Xbot.glb');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

if (existsSync(out) && sha(readFileSync(out)) === SHA256) process.exit(0);
mkdirSync(dirname(out), { recursive: true });
let buf;
try {
  const res = await fetch(URL_);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  buf = Buffer.from(await res.arrayBuffer());
} catch (err) {
  // behind a proxy that Node's fetch does not pick up, curl usually still works
  console.warn(`fetch failed (${err.message}); trying curl`);
  buf = execFileSync('curl', ['-fsSL', URL_], { maxBuffer: 64 * 1024 * 1024 });
}
if (sha(buf) !== SHA256) { console.error('Xbot.glb: checksum mismatch, not saved'); process.exit(1); }
writeFileSync(out, buf);
console.log(`vendor/Xbot.glb fetched (${buf.length} bytes)`);
