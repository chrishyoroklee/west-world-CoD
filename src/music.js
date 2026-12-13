// The score. Instruments are synthesised into buffers; the tune is data that a step
// sequencer in game.js plays, so the arrangement can follow the fight. Everything here
// is pure and can be rendered and measured outside the browser.
const TAU = Math.PI * 2;
export const BPM = 96, STEPS = 16, BARS = 16, STEP_SEC = 60 / BPM / 4; // two passes over an eight-bar progression in D minor
export const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1; }
function finish(x, sr, peak = 0.9, fade = 0.03) {
  let m = 0; for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i]));
  const k = m > 0 ? peak / m : 1, f = Math.floor(sr * fade);
  for (let i = 0; i < x.length; i++) x[i] *= k * Math.min(1, (x.length - 1 - i) / f);
  return x;
}

// A plucked string (Karplus-Strong): a burst of noise circulating in a delay line that
// loses its top end on every pass. Rendered slightly off pitch, then resampled exactly.
export function pluck(sr, midi, o) {
  const f = hz(midi) * (o.detune || 1), n = Math.floor(sr * o.len), L = Math.max(2, Math.round(sr / f)), loop = L + (1 - o.bright), ratio = (sr / f) / loop;
  const m = Math.ceil(n / ratio) + 4, y = new Float32Array(m), line = new Float32Array(L), r = rng(midi * 131 + o.seed);
  let lp = 0;
  for (let i = 0; i < L; i++) { lp += o.pick * (r() - lp); line[i] = lp; }                         // how hard the pick is
  const off = Math.max(1, Math.floor(L * o.pos)), exc = line.slice();
  for (let i = 0; i < L; i++) line[i] = exc[i] - exc[(i + off) % L] * 0.85;                          // and where along the string it strikes
  let dc = 0; for (let i = 0; i < L; i++) dc += line[i]; dc /= L; for (let i = 0; i < L; i++) line[i] -= dc;
  const rho = Math.exp(-(1 / f) / o.tau);
  let prev = 0, idx = 0;
  for (let i = 0; i < m; i++) {
    const cur = line[idx], v = rho * (o.bright * cur + (1 - o.bright) * prev);
    y[i] = cur; prev = cur; line[idx] = v; idx = idx + 1 === L ? 0 : idx + 1;
  }
  const out = new Float32Array(n);
  let hp = 0;
  for (let i = 0; i < n; i++) {
    const p = i / ratio, k = Math.floor(p), a = p - k, t = i / sr;
    let v = y[k] * (1 - a) + y[k + 1] * a;
    hp += 0.012 * (v - hp); v -= hp;                                                                 // no rumble
    if (o.trem) v *= 1 - o.trem * (0.5 - 0.5 * Math.cos(TAU * 6.2 * Math.max(0, t - 0.08)));
    out[i] = Math.tanh(v * (o.drive || 1) * 2.2) * Math.min(1, t / 0.002);
  }
  return finish(out, sr);
}
export const NYLON = { len: 2.6, seed: 1, bright: 0.52, pick: 0.35, pos: 0.28, tau: 0.9 };            // fingerpicked guitar
export const TWANG = { len: 2.8, seed: 2, bright: 0.86, pick: 0.8, pos: 0.11, tau: 1.3, trem: 0.3, drive: 1.5 }; // picked hard by the bridge, through a tremolo
export const MUTE = { len: 0.4, seed: 3, bright: 0.5, pick: 0.6, pos: 0.16, tau: 0.07, drive: 1.3 };  // palm-muted
export const BASS = { len: 1.8, seed: 4, bright: 0.5, pick: 0.2, pos: 0.3, tau: 0.8 };
export function tack(sr, midi) { // saloon piano: two strings a few cents apart and a hard little hammer
  const a = pluck(sr, midi, { len: 1.6, seed: 5, bright: 0.7, pick: 0.55, pos: 0.13, tau: 0.6, detune: 1.004 });
  const b = pluck(sr, midi, { len: 1.6, seed: 6, bright: 0.66, pick: 0.5, pos: 0.15, tau: 0.7, detune: 0.9955 });
  const r = rng(midi + 9);
  for (let i = 0; i < a.length; i++) a[i] = (a[i] + b[i]) * 0.5 + r() * 0.25 * Math.exp(-i / (sr * 0.003));
  return finish(a, sr);
}

// Whistling: a nearly pure tone that scoops up to the note, with vibrato arriving late and breath in it.
export function whistle(sr, midi, dur) {
  const f0 = hz(midi), n = Math.floor(sr * (dur + 0.22)), out = new Float32Array(n), r = rng(midi * 17 + Math.round(dur * 100));
  let ph = 0, lo = 0, bp = 0, drift = 0;
  const q = 9, w = 2 * Math.sin(Math.PI * Math.min(f0, sr / 7) / sr);
  for (let i = 0; i < n; i++) {
    const t = i / sr, vib = Math.min(1, Math.max(0, (t - 0.22) / 0.3)) * 0.2 * Math.sin(TAU * 5.4 * t);
    drift += 0.0006 * (r() - drift);
    ph += TAU * f0 * Math.pow(2, (-0.6 * Math.exp(-t / 0.04) + vib + drift * 4) / 12) / sr;
    const hi = r() - lo - bp / q; bp += w * hi; lo += w * bp;                                         // breath, tuned to the note
    const env = Math.min(1, t / 0.055) * (t > dur ? Math.exp(-(t - dur) / 0.06) : 1);
    out[i] = (Math.sin(ph) + 0.06 * Math.sin(2 * ph) + bp * 0.16) * env;
  }
  return finish(out, sr, 0.8, 0.01);
}

export function perc(sr, kind) {
  const P = { snare: 0.28, tom: 0.5, shake: 0.07, tamb: 0.22, clop: 0.1, rim: 0.06 }, n = Math.floor(sr * P[kind]), out = new Float32Array(n), r = rng(kind.length * 97 + kind.charCodeAt(0));
  let lo = 0, hi = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr, x = r();
    lo += 0.25 * (x - lo); hi = x - lo;
    if (kind === 'snare') out[i] = hi * Math.exp(-t / 0.055) * 0.9 + lo * Math.exp(-t / 0.03) * 0.6 + Math.sin(TAU * (185 + 60 * Math.exp(-t / 0.01)) * t) * Math.exp(-t / 0.04) * 0.7; // brushes on a field drum
    else if (kind === 'tom') out[i] = Math.sin(TAU * (72 * t + 60 * 0.03 * (1 - Math.exp(-t / 0.03)))) * Math.exp(-t / 0.16) + lo * Math.exp(-t / 0.012) * 0.8;                       // a big skin, hit soft
    else if (kind === 'shake') out[i] = hi * Math.min(1, t / 0.012) * Math.exp(-t / 0.018);
    else if (kind === 'tamb') out[i] = hi * Math.exp(-t / 0.05) * 0.5 + (Math.sin(TAU * 6100 * t) + Math.sin(TAU * 7900 * t + 1) + Math.sin(TAU * 9300 * t + 2)) * Math.exp(-t / 0.07) * 0.2;
    else if (kind === 'clop') out[i] = (Math.sin(TAU * 820 * t) + 0.6 * Math.sin(TAU * 1310 * t)) * Math.exp(-t / 0.014) + hi * Math.exp(-t / 0.002) * 0.4;                          // coconut-shell hooves
    else out[i] = Math.sin(TAU * 1700 * t) * Math.exp(-t / 0.006) + hi * Math.exp(-t / 0.002);
  }
  return finish(out, sr, 0.9, 0.004);
}

// ---- the tune
// [root (octave 2), minor?] for each bar: Dm Dm F C | Dm Bb A A
const PROG = [[38, 1], [38, 1], [41, 0], [36, 0], [38, 1], [34, 0], [33, 0], [33, 0]];
// the whistled melody of the first pass: [step, note, length in steps] per bar
const TUNE = [
  [[0, 81, 6], [8, 77, 2], [10, 79, 2], [12, 81, 4]],
  [[0, 86, 8], [10, 84, 2], [12, 81, 4]],
  [[0, 84, 6], [6, 81, 2], [8, 77, 4], [12, 81, 4]],
  [[0, 79, 10], [12, 76, 2], [14, 79, 2]],
  [[0, 81, 4], [4, 86, 4], [8, 89, 4], [12, 88, 2], [14, 86, 2]],
  [[0, 86, 6], [6, 82, 2], [8, 77, 4], [12, 82, 4]],
  [[0, 81, 8], [8, 85, 4], [12, 88, 4]],
  [[0, 88, 4], [4, 85, 4], [8, 81, 8]],
];
// the second pass answers it low on the twanging guitar
const ANSWER = [
  [[0, 62], [8, 65], [12, 69]], [[0, 74]], [[0, 72], [4, 69], [8, 65]], [[0, 67], [12, 64]],
  [[0, 62], [4, 69], [8, 74]], [[0, 70], [8, 65]], [[0, 69], [8, 73]], [[0, 76], [4, 73], [8, 69]],
];
// over the fight the whistle holds long notes high above the gallop
const HIGH = [[[0, 81, 16]], [], [[0, 84, 16]], [[0, 79, 14]], [[0, 81, 8], [8, 86, 8]], [[0, 86, 16]], [[0, 85, 16]], [[0, 88, 8], [8, 81, 8]]];

/** Everything sounded in one bar: { step, inst, midi, dur (steps), vel, layer }. Layers are mixed by the game. */
export function events(bar) {
  const b = bar % 8, pass = Math.floor(bar / 8) % 2, [root, minor] = PROG[b], T = minor ? 3 : 4, r3 = root + 12, ev = [];
  const add = (layer, inst, step, midi, vel, dur = 4) => ev.push({ layer, inst, step, midi, vel, dur });
  // quiet street: fingerpicked chords, a bass note under them, the whistle or its answer
  const arp = pass ? [0, 12, 12 + T, 19, 12 + T, 12, 7, 12] : [0, 7, 12, 12 + T, 7, 12, 12 + T, 19], av = [0.9, 0.5, 0.6, 0.7, 0.5, 0.6, 0.7, 0.5];
  arp.forEach((o, i) => add('calm', 'nylon', i * 2, r3 + o, av[i] * 0.8));
  add('calm', 'bass', 0, root, 0.7); if (b % 2 === 0) add('calm', 'bass', 8, root + 7, 0.4);
  if (b % 2 === 1) { add('calm', 'clop', 12, 0, 0.25); add('calm', 'clop', 14, 0, 0.18); }
  if (!pass) for (const [s, m, d] of TUNE[b]) add('lead', 'whistle', s, m, 0.75, d);
  else for (const [s, m] of ANSWER[b]) add('lead', 'twang', s, m, 0.6);
  // the fight: a galloping muted string, bass, drums, a riff on the twanging guitar
  for (let beat = 0; beat < 4; beat++) { add('fight', 'mute', beat * 4, r3, 0.9); add('fight', 'mute', beat * 4 + 2, r3, 0.5); add('fight', 'mute', beat * 4 + 3, r3 + (beat % 2 ? 7 : 0), 0.62); }
  add('fight', 'bass', 0, root, 0.95); add('fight', 'bass', 8, root + 7, 0.75); add('fight', 'bass', 14, root, 0.55);
  add('fight', 'tom', 0, 0, 0.9); add('fight', 'tom', 10, 0, 0.45); add('fight', 'tom', 11, 0, 0.6);
  add('fight', 'snare', 4, 0, 0.8); add('fight', 'snare', 12, 0, 0.85); if (b % 2) add('fight', 'snare', 15, 0, 0.35);
  for (let s = 0; s < 16; s++) add('fight', 'shake', s, 0, s % 2 ? 0.34 : 0.2);
  for (const s of [2, 6, 10, 14]) add('fight', 'tamb', s, 0, 0.3);
  const riff = b >= 6 ? [[0, 12], [2, 16], [4, 19], [6, 24], [8, 19], [10, 16], [12, 12]] : b % 2 ? [[0, 19], [3, 12 + T], [4, 12], [8, 7], [11, 12], [12, 12 + T]] : [[0, 12], [3, 12 + T], [4, 19], [6, 12 + T], [8, 12], [12, 7], [14, 12]];
  for (const [s, o] of riff) add('fight', 'twang', s, r3 + o, 0.62);
  if (b === 0) add('fight', 'bell', 0, 0, 0.5);
  if (pass) for (const [s, m, d] of HIGH[b]) add('fight', 'whistle', s, m, 0.5, d);
  // inside the saloon: somebody is at the piano
  add('saloon', 'tack', 0, r3, 0.75); add('saloon', 'tack', 8, r3 + (b % 2 ? 7 : 0) - (b % 2 ? 12 : 0) + 0, 0.65);
  for (const s of [4, 12]) for (const o of [12, 12 + T, 19]) add('saloon', 'tack', s, r3 + o, 0.42);
  const top = pass ? [[0, 24], [3, 24 + T], [6, 31], [8, 36], [11, 31], [14, 24 + T]] : [[0, 24 + T], [3, 31], [6, 24], [8, 24 + T], [11, 31], [12, 36], [14, 31]];
  for (const [s, o] of top) add('saloon', 'tack', s, r3 + o, 0.6);
  return ev;
}
// short phrases that mark a moment: [seconds, instrument, note, loudness]
export const STINGS = {
  clear: [[0, 'nylon', 50, 0.8], [0.04, 'nylon', 57, 0.7], [0.08, 'nylon', 62, 0.7], [0.12, 'nylon', 66, 0.7], [0.16, 'nylon', 69, 0.75], [0.62, 'twang', 74, 0.6]],  // a D major chord: the street is yours
  wave: [[0, 'twang', 50, 0.85], [0.3, 'twang', 53, 0.7], [0.6, 'twang', 57, 0.8]],
  over: [[0, 'twang', 62, 0.8], [0.5, 'twang', 60, 0.7], [1.0, 'twang', 58, 0.7], [1.5, 'twang', 57, 0.8], [1.52, 'bass', 33, 0.9]],
};
/** Renders the buffer for one instrument and note. */
export function render(sr, inst, midi, dur) {
  if (inst === 'nylon') return pluck(sr, midi, NYLON);
  if (inst === 'twang') return pluck(sr, midi, TWANG);
  if (inst === 'mute') return pluck(sr, midi, MUTE);
  if (inst === 'bass') return pluck(sr, midi, BASS);
  if (inst === 'tack') return tack(sr, midi);
  if (inst === 'whistle') return whistle(sr, midi, dur * STEP_SEC);
  return perc(sr, inst);
}
export const key = (e) => (e.inst === 'whistle' ? `whistle:${e.midi}:${e.dur}` : /^(nylon|twang|mute|bass|tack)$/.test(e.inst) ? `${e.inst}:${e.midi}` : e.inst);
