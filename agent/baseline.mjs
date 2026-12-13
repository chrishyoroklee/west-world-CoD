// A scripted player, to show the interface end to end and give a number to beat.
//   node agent/baseline.mjs [--episodes 3] [--seed 1] [--frames out-dir]
// It faces the nearest enemy it can see, holds a little low of the head, fires when lined up, sidesteps while
// shooting, walks toward the nearest enemy when none is in view, and reloads when dry. It never takes cover.
import fs from 'node:fs';
import path from 'node:path';
import { DustfallEnv } from './env.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : fallback; };
const episodes = +arg('episodes', 3), seed0 = +arg('seed', 1), frames = arg('frames', null);

export function policy(obs, n) {
  const me = obs.player, gun = me.weapons[me.weapon];
  const target = obs.enemies.find((e) => e.visible) || obs.enemies[0];
  const action = { move: [0, 0], look: [0, 0] };
  if (target) {
    action.look = [target.bearing, target.elevation - 0.02];
    const lined = Math.abs(target.bearing) < 0.03 && Math.abs(target.elevation) < 0.06;
    action.fire = target.visible && lined;
    action.aim = target.visible && target.dist > 12;
    action.move = target.visible ? [0, (n >> 4) % 2 ? 1 : -1] : [1, 0];
  }
  if (gun.ammo === 0) action.reload = true;
  return action;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const env = await DustfallEnv.create();
  if (frames) fs.mkdirSync(frames, { recursive: true });
  for (let ep = 0; ep < episodes; ep++) {
    let obs = await env.reset({ seed: seed0 + ep, render: false }), total = 0, done = false, n = 0;
    const t0 = Date.now();
    for (; !done && n < 6000; n++) {
      const r = await env.step(policy(obs, n), 6);
      obs = r.observation; total += r.reward; done = r.done;
      if (frames && n % 50 === 0) fs.writeFileSync(path.join(frames, `ep${ep}-${String(n).padStart(5, '0')}.jpg`), await env.screenshot());
    }
    console.log(`seed ${seed0 + ep}: loop ${obs.wave}, bounty ${obs.score}, kills ${obs.kills}, accuracy ${obs.shots ? Math.round((100 * obs.hits) / obs.shots) : 0}%, return ${total.toFixed(1)}, ${obs.time.toFixed(0)} s of play in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
  await env.close();
}
