// heemb4by VR – the voice changer. Your line goes in, the same line comes out in another voice, same words and timing.
// It all happens in the headset (voice/worker.js), so there's no account, no limit and nothing leaves it.
const RATE = 22050, HOP = 256, PART = HOP * 256, SIDE = HOP * 30; // about 3 seconds at a time, with a bit of what's around it
export function createChanger({ recall, store }) {
  let voices = [], ready = null, crew = null, noGpu = recall('voiceNoGpu', false);
  /** The voices that come with the app: { id, name, tone: 256 numbers, clip } */
  const load = () => (ready ||= fetch('voice/voices.json').then((r) => (r.ok ? r.json() : [])).then((l) => { voices = l; return l; }).catch(() => { ready = null; return []; }));
  function hire(name) {
    const w = new Worker(new URL('./voice/worker.js', import.meta.url), { type: 'module', name }), jobs = new Map(); let n = 0;
    w.onmessage = ({ data: d }) => { const j = jobs.get(d.id); if (!j) return; if (d.loading !== undefined) { j.told?.(d.loading); return; } jobs.delete(d.id); d.error ? j.no(new Error(d.error)) : j.ok(d.out); };
    w.onerror = (e) => { for (const j of jobs.values()) j.no(new Error(e.message || 'stopped')); jobs.clear(); };
    return { ask: (job, o = {}, told = null) => new Promise((ok, no) => { jobs.set(++n, { ok, no, told }); w.postMessage({ id: n, job, ...o }); }), quit: () => w.terminate() };
  }
  const late = (p, ms) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error('too slow')), ms); })]).finally(() => clearTimeout(t)); };
  async function team(told) {
    if (crew) return crew;
    if (!noGpu && navigator.gpu && await navigator.gpu.requestAdapter().catch(() => null)) {
      const g = hire('gpu');
      try { await g.ask('open', {}, told); crew = { gpu: true, all: [g] }; return crew; } catch { g.quit(); }
    }
    const a = hire('cpu'); await a.ask('open', {}, told);
    crew = { gpu: false, all: [a] };
    if ((navigator.hardwareConcurrency || 2) >= 6) { const b = hire('cpu'); crew.all.push(b); b.ask('open').catch(() => {}); } // two at once is nearly twice as quick
    return crew;
  }
  const like = (a, b) => { let s = 0, p = 1e-9, q = 1e-9; for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; p += a[i] * a[i]; q += b[i] * b[i]; } return s / Math.sqrt(p * q); };
  async function plain(buffer) { // one channel, at the speed the voice model listens
    const n = Math.max(1, Math.ceil(buffer.duration * RATE)), oc = new OfflineAudioContext(1, n, RATE), s = oc.createBufferSource();
    s.buffer = buffer; s.connect(oc.destination); s.start(); return (await oc.startRendering()).getChannelData(0).slice();
  }
  /** Turns down whatever is much quieter than you (a TV in the room), between your words. */
  function quiet(x) {
    const W = 441, n = Math.ceil(x.length / W), db = new Float32Array(n);
    for (let i = 0; i < n; i++) { let e = 0; const b = Math.min(x.length, (i + 1) * W); for (let k = i * W; k < b; k++) e += x[k] * x[k]; db[i] = 10 * Math.log10(e / W + 1e-10); }
    const top = [...db].sort((a, b) => a - b)[Math.floor((n - 1) * 0.95)], open = new Float32Array(n).fill(0.05);
    for (let i = 0; i < n; i++) if (db[i] > top - 26) for (let k = Math.max(0, i - 5); k <= Math.min(n - 1, i + 9); k++) open[k] = 1;
    const env = new Float32Array(x.length); let g = open[0];
    for (let i = 0; i < x.length; i++) { const t = open[Math.floor(i / W)]; g += (t - g) * (t > g ? 0.01 : 0.002); env[i] = g; }
    return env;
  }
  const rms = (x) => { let s = 0; for (const v of x) s += v * v; return Math.sqrt(s / Math.max(1, x.length)); };
  /** buffer: what you said. voice: one from load(). Gives { x, rate }, as long as what went in. stop(): true when it's no longer wanted. */
  async function change(buffer, voice, told = () => {}, stop = () => false) {
    const c = await team((v) => told('load', v)); if (stop()) return null;
    const x = await plain(buffer), env = quiet(x), to = new Float32Array(voice.tone);
    for (let i = 0; i < x.length; i++) x[i] *= env[i];
    const said = x.filter((_, i) => env[i] > 0.9), from = await c.all[0].ask('tone', { x: said.length > RATE ? said.slice(0, RATE * 20) : x.slice() });
    const n = Math.ceil(x.length / PART), out = new Float32Array(n * PART), FADE = HOP * 2; let next = 0, done = 0, checked = !c.gpu;
    told('work', 0);
    const one = async (w, i) => {
      const part = new Float32Array(PART + SIDE * 2); // every piece is the same size, so the graphics chip only has to get ready once
      for (let k = 0; k < part.length; k++) part[k] = x[i * PART - SIDE + k] || 0;
      const y = await late(w.ask('swap', { x: part.slice(), from, to }), c.gpu ? 40000 : 400000);
      if (!checked && rms(part) > 0.01) { // the first time, make sure this graphics chip gets it right
        const t = await w.ask('tone', { x: y.slice() });
        if (!Number.isFinite(y[y.length >> 1]) || !(rms(y) > 0.001) || !(like(t, to) > like(t, from))) throw new Error('wrong sound');
        checked = true;
      }
      for (let k = -FADE; k < PART + FADE; k++) { // pieces melt into each other
        const at = i * PART + k; if (at < 0 || at >= out.length) continue;
        const f = Math.min(1, (k + FADE) / (2 * FADE), (PART + FADE - k) / (2 * FADE)), edge = (i === 0 && k < FADE) || (i === n - 1 && k >= PART - FADE);
        out[at] += (y[SIDE + k] || 0) * (edge ? 1 : f);
      }
      told('work', ++done / n);
    };
    try { await Promise.all(c.all.map(async (w) => { while (next < n && !stop()) await one(w, next++); })); }
    catch (e) {
      for (const w of c.all) w.quit(); crew = null;
      if (!c.gpu) throw e;
      noGpu = true; store('voiceNoGpu', true); return change(buffer, voice, told, stop); // slower, but it always works
    }
    if (stop()) return null;
    const y = out.slice(0, x.length), k = rms(x) / (rms(y) || 1); let peak = 0;
    for (let i = 0; i < y.length; i++) { y[i] *= k * env[i]; peak = Math.max(peak, Math.abs(y[i])); }
    if (peak > 0.97) for (let i = 0; i < y.length; i++) y[i] *= 0.97 / peak;
    return { x: y, rate: RATE };
  }
  /** Frees the memory when nothing has been changed for a while. */
  const rest = () => { crew?.all.forEach((w) => w.quit()); crew = null; };
  return { load, change, rest, get voices() { return voices; }, get gpu() { return crew?.gpu; } };
}
