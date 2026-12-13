// Dustfall as an environment: a headless browser running the built game, stepped from Node.
//
//   import { DustfallEnv } from './env.mjs';
//   const env = await DustfallEnv.create();
//   let obs = await env.reset({ seed: 1 });
//   const { observation, reward, done, info } = await env.step({ move: [1, 0], look: [0.1, 0], fire: true });
//   await env.close();
//
// Needs `npm run build` first, and Playwright with a Chromium: npm i -D playwright && npx playwright install chromium
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };

// a static file server for dist/ on a free local port
export function serve(dir = DIST) {
  if (!fs.existsSync(path.join(dir, 'game.js'))) throw new Error(`${dir}/game.js is missing. Run "npm run build" first.`);
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.join(dir, name);
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() })));
}

async function loadChromium() {
  try { return (await import('playwright')).chromium; } catch (e) { /* not a dependency of this folder; try a global install */ }
  try { return createRequire(import.meta.url)('playwright').chromium; } catch (e) { /* fall through */ }
  try { return createRequire(process.cwd() + '/')('playwright').chromium; } catch (e) { /* fall through */ }
  throw new Error('Playwright is not installed. Run: npm i -D playwright && npx playwright install chromium');
}

export class DustfallEnv {
  // url: a page already serving the game (otherwise dist/ is served locally). gpu: false uses software rendering,
  // which works anywhere; set it to true on a machine with a real GPU if you want frames quickly.
  static async create({ url, headless = true, width = 640, height = 360, gpu = false, executablePath } = {}) {
    const env = new DustfallEnv();
    env.server = url ? null : await serve();
    const chromium = await loadChromium();
    env.browser = await chromium.launch({ headless, executablePath, args: gpu ? [] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    env.page = await env.browser.newPage({ viewport: { width, height } });
    env.page.on('pageerror', (e) => console.error('[dustfall page error]', e.message));
    await env.page.goto((url || env.server.url) + '?agent');
    await env.page.evaluate('window.dustfall.ready');
    return env;
  }

  // Start an episode. { seed } makes it repeatable. { render: false } skips drawing between steps (faster; screenshot() still works).
  reset(options = {}) { return this.page.evaluate((o) => window.dustfall.reset(o), options); }

  // Hold one action for `ticks` sixtieths of a second. Returns { observation, reward, done, info }.
  step(action = {}, ticks = 6) { return this.page.evaluate(([a, n]) => window.dustfall.step(a, n), [action, ticks]); }

  observe() { return this.page.evaluate(() => window.dustfall.observe()); }
  map() { return this.page.evaluate(() => window.dustfall.map()); }

  // The player's view as a JPEG (or PNG) Buffer.
  async screenshot(type = 'image/jpeg', quality = 0.8) {
    const data = await this.page.evaluate(([t, q]) => window.dustfall.screenshot(t, q), [type, quality]);
    return Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
  }

  async close() { await this.browser?.close(); this.server?.close(); }
}
