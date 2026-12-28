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
self.onmessage = async ({ data: { id, job, x, from, to } }) => {
  try {
    let out;
    if (job === 'tone') out = await toneOf(x);
    else {
      swap ||= open('swap.onnx', (v) => self.postMessage({ id, loading: v })).catch((e) => { swap = null; throw e; });
      const s = await swap;
      if (job === 'swap') out = (await s.run({ audio: T(x, [1, x.length]), se_src: T(from, [1, 256, 1]), se_tgt: T(to, [1, 256, 1]), tau: T(new Float32Array([0.3]), []) })).wav.data.slice();
    }
    self.postMessage({ id, out }, out ? [out.buffer] : []);
  } catch (e) { self.postMessage({ id, error: String(e?.message || e) }); }
};
