// Procedural sound design. Every sample is rendered once into a Float32Array, so the
// functions are pure and can be checked outside the browser.
const TAU = Math.PI * 2;
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1; }
function noise(n, r) { const x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = r(); return x; }
function lowpass(x, sr, hz) { const a = 1 - Math.exp(-TAU * hz / sr); let y = 0; for (let i = 0; i < x.length; i++) { y += a * (x[i] - y); x[i] = y; } return x; }
function highpass(x, sr, hz) { const a = 1 - Math.exp(-TAU * hz / sr); let y = 0; for (let i = 0; i < x.length; i++) { y += a * (x[i] - y); x[i] -= y; } return x; }
function sweepBand(x, sr, f0, f1, q) { // state-variable band-pass whose centre glides from f0 to f1
  let lo = 0, bp = 0; const n = x.length;
  for (let i = 0; i < n; i++) {
    const f = f0 * Math.pow(f1 / f0, i / n), w = 2 * Math.sin(Math.PI * Math.min(f, sr / 6.5) / sr), hi = x[i] - lo - bp / q;
    bp += w * hi; lo += w * bp; x[i] = bp;
  }
  return x;
}
function finish(x, sr, peak = 0.95, fade = 0.02) {
  let m = 0; for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i]));
  const k = m > 0 ? peak / m : 1, f = Math.floor(sr * fade);
  for (let i = 0; i < x.length; i++) x[i] *= k * Math.min(1, (x.length - 1 - i) / f);
  return x;
}
const chirp = (t, f0, f1, tau) => Math.sin(TAU * (f1 * t + (f0 - f1) * tau * (1 - Math.exp(-t / tau)))); // pitch falls f0 -> f1

// A gunshot is four overlapping events: the muzzle crack (a few ms, full band), the body
// of the blast, a chest-thump of low end, and a rumble that the echo then carries off.
export function gunshot(sr, o) {
  const n = Math.floor(sr * o.len), out = new Float32Array(n), r = rng(o.seed);
  const crack = highpass(noise(n, r), sr, 1700);
  const body = lowpass(highpass(noise(n, r), sr, 220), sr, 2400);
  const boom = lowpass(lowpass(noise(n, r), sr, 380), sr, 380);
  const tail = lowpass(highpass(noise(n, r), sr, 120), sr, 1100);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const v = crack[i] * o.crack * Math.exp(-t / 0.005) * 1.3
      + body[i] * o.body * Math.exp(-t / 0.032) * 2.4
      + boom[i] * o.boom * Math.exp(-t / 0.1) * 5.5
      + chirp(t, o.boomHz, 42, 0.045) * o.boom * Math.exp(-t / 0.085) * 0.95
      + tail[i] * o.tail * Math.exp(-t / 0.3) * 0.55;
    out[i] = Math.tanh(v * Math.min(1, t / 0.0003) * o.drive); // hard saturation, as every recorded gunshot is
  }
  return finish(out, sr);
}
export const PISTOL = { len: 1.2, seed: 11, crack: 1, body: 1, boom: 1, boomHz: 150, tail: 0.8, drive: 3.2 };
export const PISTOL_B = { ...PISTOL, seed: 29, boomHz: 138, body: 1.1 };
export const RIFLE = { len: 1.6, seed: 47, crack: 1.5, body: 0.85, boom: 0.75, boomHz: 190, tail: 1.3, drive: 3.6 };

// Open desert with a wooden street in it: early slap-back off the storefronts, later
// returns from the mesas, over a short diffuse wash.
export function canyonIR(sr, ch) {
  const n = Math.floor(sr * 3.4), out = new Float32Array(n), r = rng(101 + ch * 977);
  const hi = lowpass(noise(n, r), sr, 2600), lo = lowpass(noise(n, r), sr, 520);
  for (let i = 0; i < n; i++) { const t = i / sr, on = Math.min(1, Math.max(0, (t - 0.02) / 0.03)); out[i] = on * (hi[i] * Math.exp(-t / 0.5) * 0.55 + lo[i] * Math.exp(-t / 1.0) * 1.1); }
  const echoes = [[0.085, 0.95, 5200], [0.15, 0.75, 4200], [0.26, 0.6, 3000], [0.4, 0.5, 2200], [0.62, 0.42, 1500], [0.97, 0.36, 1100], [1.45, 0.28, 800], [2.1, 0.18, 600]];
  echoes.forEach(([at, gain, hz], k) => {
    const len = Math.floor(sr * (0.03 + k * 0.03)), e = lowpass(noise(len, r), sr, hz), start = Math.floor(sr * (at + r() * 0.012));
    const side = (k + ch) % 2 ? 1 : 0.55 + 0.2 * r();
    for (let i = 0; i < len && start + i < n; i++) out[start + i] += e[i] * Math.exp(-i / (len * 0.3)) * gain * side * 5 * Math.sqrt(5200 / hz);
  });
  return finish(out, sr, 0.9, 0.3);
}

function clicks(sr, len, list, seed) { // list of [time, [partials], decay, gain, noiseGain]
  const n = Math.floor(sr * len), out = new Float32Array(n), r = rng(seed), hiss = highpass(noise(n, r), sr, 2500);
  for (const [at, fs, tau, gain, ng] of list) {
    const s = Math.floor(at * sr);
    for (let i = s; i < n; i++) {
      const t = (i - s) / sr, e = Math.exp(-t / tau); if (e < 0.001) break;
      let v = hiss[i] * ng * Math.exp(-t / (tau * 0.4));
      for (let k = 0; k < fs.length; k++) v += Math.sin(TAU * fs[k] * t + k) * e / (k + 1);
      out[i] += v * gain;
    }
  }
  return finish(out, sr, 0.9, 0.005);
}
export const cock = (sr) => clicks(sr, 0.2, [[0, [2350, 3810, 5730], 0.006, 0.7, 1.2], [0.075, [1480, 2620, 4410], 0.009, 1, 1.0], [0.082, [640], 0.012, 0.5, 0]], 5);
export const dryFire = (sr) => clicks(sr, 0.08, [[0, [1900, 3300], 0.007, 1, 0.8]], 6);
export const loadRound = (sr) => clicks(sr, 0.16, [[0, [3100, 4700], 0.004, 0.5, 0.8], [0.05, [1250, 2900, 5200], 0.012, 1, 0.5]], 7);
export const clink = (sr) => clicks(sr, 0.5, [[0, [2210, 3740, 5120, 6830], 0.07, 1, 0.2], [0.09, [2480, 4010], 0.05, 0.4, 0.1]], 8);

export function whiz(sr, seed) { // a round going past: the supersonic snap, then the hiss dropping in pitch
  const n = Math.floor(sr * 0.3), r = rng(seed), out = sweepBand(noise(n, r), sr, 5200 + 900 * r(), 1300, 5), snap = highpass(noise(n, r), sr, 3000);
  for (let i = 0; i < n; i++) { const t = i / sr; out[i] = out[i] * Math.min(1, t / 0.012) * Math.exp(-t / 0.07) * 0.5 + snap[i] * Math.exp(-t / 0.0012) * 2.2; }
  return finish(out, sr);
}
export function ricochet(sr, seed) {
  const n = Math.floor(sr * 0.7), out = new Float32Array(n), r = rng(seed), tick = highpass(noise(n, r), sr, 2000), f0 = 3300 + 500 * r();
  for (let i = 0; i < n; i++) {
    const t = i / sr, wob = 1 + 0.02 * Math.sin(TAU * 31 * t);
    out[i] = (chirp(t * wob, f0, 950, 0.2) + 0.45 * chirp(t * wob, f0 * 1.47, 1400, 0.16)) * Math.exp(-t / 0.17) * Math.min(1, t / 0.004) + tick[i] * Math.exp(-t / 0.004) * 1.5;
  }
  return finish(out, sr);
}
export function thud(sr, o) { // dirt, wood, a body: a damped low knock under a little grit
  const n = Math.floor(sr * o.len), out = new Float32Array(n), r = rng(o.seed), lo = lowpass(noise(n, r), sr, o.lp), grit = highpass(noise(n, r), sr, o.hp);
  for (let i = 0; i < n; i++) {
    const t = i / sr; let v = lo[i] * Math.exp(-t / o.tau) * 3 + grit[i] * o.grit * Math.exp(-t / o.gtau);
    for (const [f, a, tau] of o.tones || []) v += Math.sin(TAU * f * t) * a * Math.exp(-t / tau);
    if (o.second) { const t2 = t - o.second; if (t2 > 0) v += (lo[i] * 3 + Math.sin(TAU * 58 * t2)) * 0.8 * Math.exp(-t2 / (o.tau * 1.3)); }
    out[i] = Math.tanh(v * (o.attack ? Math.min(1, t / o.attack) : 1));
  }
  return finish(out, sr);
}
export const DIRT = { len: 0.3, seed: 21, lp: 700, tau: 0.03, hp: 1800, grit: 0.5, gtau: 0.07 };
export const WOOD = { len: 0.25, seed: 22, lp: 900, tau: 0.012, hp: 1500, grit: 0.9, gtau: 0.008, tones: [[190, 1.2, 0.035], [430, 0.7, 0.025], [910, 0.3, 0.015]] };
export const FLESH = { len: 0.2, seed: 23, lp: 520, tau: 0.024, hp: 2500, grit: 0.25, gtau: 0.01, tones: [[95, 1, 0.04]] };
export const BODYFALL = { len: 0.7, seed: 24, lp: 210, tau: 0.07, hp: 1500, grit: 0.12, gtau: 0.16, tones: [[62, 1, 0.09]], second: 0.17 };
export const STEP = { len: 0.18, seed: 25, lp: 420, tau: 0.03, hp: 1700, grit: 0.22, gtau: 0.05, attack: 0.004 };
export const STEP_B = { ...STEP, seed: 26, lp: 340 };
export const STEP_C = { ...STEP, seed: 27, lp: 500, grit: 0.3 };
export const LAND = { len: 0.35, seed: 28, lp: 260, tau: 0.06, hp: 1400, grit: 0.3, gtau: 0.1, tones: [[70, 0.8, 0.07]] };
export const HURT = { len: 0.4, seed: 30, lp: 300, tau: 0.08, hp: 3000, grit: 0.05, gtau: 0.02, tones: [[88, 1.2, 0.12], [47, 0.8, 0.16]] };

export function whoosh(sr, o) {
  const n = Math.floor(sr * o.len), out = sweepBand(noise(n, rng(o.seed)), sr, o.f0, o.f1, 1.6);
  for (let i = 0; i < n; i++) { const t = i / sr; out[i] *= Math.min(1, t / o.attack) * Math.exp(-Math.max(0, t - o.attack) / o.tau); }
  return finish(out, sr);
}
export const SWING = { len: 0.4, seed: 31, f0: 350, f1: 1100, attack: 0.12, tau: 0.07 };
export const CLOTH = { len: 0.25, seed: 32, f0: 500, f1: 900, attack: 0.05, tau: 0.06 };

export function bell(sr) { // the church bell: inharmonic partials, the high ones dying first
  const n = Math.floor(sr * 3.6), out = new Float32Array(n), f = 196;
  const parts = [[0.5, 0.5, 2.6], [1, 1, 2.0], [1.19, 0.7, 1.5], [1.5, 0.45, 1.2], [2, 0.6, 0.9], [2.51, 0.3, 0.6], [2.66, 0.25, 0.5], [3.01, 0.2, 0.4], [4.1, 0.15, 0.25]];
  for (let i = 0; i < n; i++) { const t = i / sr; let v = 0; for (const [m, a, tau] of parts) v += Math.sin(TAU * f * m * t + m) * a * Math.exp(-t / tau); out[i] = v * Math.min(1, t / 0.003); }
  return finish(out, sr, 0.9, 0.2);
}
export const SHOTGUN = { len: 1.6, seed: 61, crack: 0.9, body: 1.4, boom: 1.6, boomHz: 118, tail: 1.3, drive: 4.2 };
export const lever = (sr) => clicks(sr, 0.42, [[0, [1120, 2050, 3400], 0.012, 1, 1.0], [0.05, [520, 1300], 0.02, 0.6, 0.4], [0.2, [1420, 2600, 4300], 0.01, 1, 1.1], [0.245, [760, 1850], 0.016, 0.7, 0.5]], 12);
export const breakOpen = (sr) => clicks(sr, 0.22, [[0, [410, 980, 1900], 0.03, 1, 0.7], [0.03, [2300, 3900], 0.006, 0.4, 0.8]], 13);
export const shellIn = (sr) => clicks(sr, 0.2, [[0, [300, 720, 1500], 0.022, 1, 0.5], [0.06, [2100], 0.006, 0.3, 0.5]], 14);
