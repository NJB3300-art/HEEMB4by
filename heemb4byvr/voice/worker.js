// heemb4by VR – turns one voice into another, right here in the headset. Nothing is sent anywhere.
// The voice model is OpenVoice V2 by MyShell.ai (MIT license), run by ONNX Runtime Web (MIT license).
const here = new URL('./', import.meta.url).href, gpu = /gpu/.test(self.name); // the graphics chip is much quicker; the processor is the backup
let ort = null;
const engine = async () => { if (!ort) { ort = await import(gpu ? './ort.webgpu.min.mjs' : './ort.wasm.min.mjs'); ort.env.wasm.wasmPaths = here; ort.env.wasm.numThreads = 1; ort.env.logLevel = 'error'; } return ort; };
/** A big file, kept in the browser after the first time. */
async function file(name, told) {
  let box = null; try { box = await caches.open('heemb4by-voice-1'); } catch { /* private window: fetched every time */ }
  const kept = await box?.match(here + name).catch(() => null);
  if (kept) return new Uint8Array(await kept.arrayBuffer());
  const r = await fetch(here + name); if (!r.ok) throw new Error('The voices could not be loaded');
  const all = +r.headers.get('content-length') || 0, parts = []; let n = 0;
  for (const rd = r.body.getReader(); ;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; told?.(all ? Math.min(1, n / all) : 0); }
  const out = new Uint8Array(n); let p = 0; for (const c of parts) { out.set(c, p); p += c.length; }
  try { await box?.put(here + name, new Response(out)); } catch { /* no room: fine */ }
  return out;
}
let tone = null, swap = null;
const open = async (name, told) => { const o = await engine(); return o.InferenceSession.create(await file(name, told), { executionProviders: gpu && name === 'swap.onnx' ? ['webgpu'] : ['wasm'], graphOptimizationLevel: 'all' }); };
const T = (d, s) => new ort.Tensor('float32', d, s);
async function toneOf(x) { tone ||= open('tone.onnx').catch((e) => { tone = null; throw e; }); return (await (await tone).run({ audio: T(x, [1, x.length]) })).se.data.slice(); }
/* ---------- the finish: the model leaves a voice a bit dull, so its tone is matched to how that voice really sounds,
   and your own breath and s, t and f sounds are kept instead of made-up ones. x: what you said, y: the new voice, both 44100 a second. */
const N = 2048, H = 512, SR = 44100, B = N / 2 + 1, hz = (k) => k * SR / N, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const EDGE = [0, 200, 400, 700, 1000, 1400, 1900, 2500, 3200, 4000, 5000, 6200, 7500, 9000, 10500];
const cs = new Float64Array(N / 2), sn = new Float64Array(N / 2), win = new Float64Array(N), flip = new Uint16Array(N);
for (let i = 0; i < N / 2; i++) { cs[i] = Math.cos(2 * Math.PI * i / N); sn[i] = Math.sin(2 * Math.PI * i / N); }
for (let i = 0; i < N; i++) { win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N); let r = 0; for (let b = 0; b < 11; b++) r |= (i >> b & 1) << (10 - b); flip[i] = r; }
function fft(re, im) {
  for (let i = 0; i < N; i++) { const j = flip[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let s = 2; s <= N; s *= 2) for (let i = 0, h = s / 2, k = N / s; i < N; i += s) for (let j = 0; j < h; j++) {
    const a = i + j, b = a + h, c = cs[j * k], d = sn[j * k], p = re[b] * c + im[b] * d, q = im[b] * c - re[b] * d;
    re[b] = re[a] - p; im[b] = im[a] - q; re[a] += p; im[a] += q;
  }
}
function finish(x, y, eq) {
  const n = Math.min(x.length, y.length), T = Math.ceil(n / H) + 1, out = new Float32Array(n), mid = EDGE.slice(1).map((e, i) => (e + EDGE[i]) / 2);
  const g = new Float64Array(B), top = new Float64Array(B), hi = new Float64Array(B);
  for (let k = 0; k < B; k++) {
    const f = hz(k); let i = 0; while (i < mid.length - 1 && f > mid[i + 1]) i++;
    const t = i < mid.length - 1 ? clamp((f - mid[i]) / (mid[i + 1] - mid[i]), 0, 1) : 0;
    g[k] = f > 10500 ? 0 : 10 ** ((eq[i] + (eq[Math.min(i + 1, eq.length - 1)] - eq[i]) * t) / 20);
    hi[k] = f < 10500 ? clamp((f - 1800) / 800, 0, 1) : 0; top[k] = clamp((f - 10000) / 700, 0, 1);
  }
  const at = (f) => Math.round(f * N / SR), sum = (a, b, p, q) => { let s = 1e-9; for (let k = at(a); k < at(b); k++) s += p[k] * p[k] + q[k] * q[k]; return s; };
  const xr = new Float64Array(N), xi = new Float64Array(N), yr = new Float64Array(N), yi = new Float64Array(N), hiss = new Float32Array(T + 2);
  const load = (s, t, r, m) => { for (let i = 0; i < N; i++) { r[i] = (s[t * H - N / 2 + i] || 0) * win[i]; m[i] = 0; } fft(r, m); };
  for (let t = 0; t < T; t++) { load(x, t, xr, xi); hiss[t + 1] = 1 / (1 + Math.exp(-5 * Math.log10(sum(3000, 10000, xr, xi) / sum(100, 1000, xr, xi)))); }
  for (let t = 0; t < T; t++) {
    load(x, t, xr, xi); load(y, t, yr, yi);
    for (let k = 0; k < B; k++) { yr[k] *= g[k]; yi[k] *= g[k]; }
    const u = 0.7 * (hiss[t] * 0.25 + hiss[t + 1] * 0.5 + hiss[t + 2] * 0.25);
    const a = Math.sqrt(clamp(sum(2000, 10000, yr, yi) / sum(2000, 10000, xr, xi), 0.1, 4)), b = Math.sqrt(clamp(sum(8000, 10500, yr, yi) / sum(8000, 10500, xr, xi), 0.05, 2.5));
    for (let k = 0; k < B; k++) { const m = u * hi[k], z = a * m + b * top[k]; yr[k] = yr[k] * (1 - m) + xr[k] * z; yi[k] = -(yi[k] * (1 - m) + xi[k] * z); }
    yi[0] = yi[B - 1] = 0; for (let k = 1; k < B - 1; k++) { yr[N - k] = yr[k]; yi[N - k] = -yi[k]; }
    fft(yr, yi); // turned around above, so this goes back to sound
    for (let i = 0, o = t * H - N / 2; i < N; i++, o++) if (o >= 0 && o < n) out[o] += yr[i] / N * win[i] / 1.5;
  }
  return out;
}
self.onmessage = async ({ data: { id, job, x, from, to, y, eq } }) => {
  try {
    let out;
    if (job === 'tone') out = await toneOf(x);
    else if (job === 'finish') out = finish(x, y, eq);
    else {
      swap ||= open('swap.onnx', (v) => self.postMessage({ id, loading: v })).catch((e) => { swap = null; throw e; });
      const s = await swap;
      if (job === 'swap') out = (await s.run({ audio: T(x, [1, x.length]), se_src: T(from, [1, 256, 1]), se_tgt: T(to, [1, 256, 1]), tau: T(new Float32Array([0.3]), []) })).wav.data.slice();
    }
    self.postMessage({ id, out }, out ? [out.buffer] : []);
  } catch (e) { self.postMessage({ id, error: String(e?.message || e) }); }
};
