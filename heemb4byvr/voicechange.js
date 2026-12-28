// heemb4by VR – the voice changer. Your line goes in, the same line comes out in another voice, same words and timing.
// It all happens in the headset (voice/worker.js), so there's no account, no limit and nothing leaves it.
const RATE = 22050, FULL = RATE * 2, HOP = 256, PART = HOP * 256, SIDE = HOP * 30; // about 3 seconds at a time, with a bit of what's around it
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
  async function plain(buffer, rate = RATE) { // one channel, at the speed the voice model listens
    const n = Math.max(1, Math.ceil(buffer.duration * rate)), oc = new OfflineAudioContext(1, n, rate), s = oc.createBufferSource();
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
  /** Where to cut a line into pieces: at the quietest moments, so you can't hear where they meet. */
  function cuts(x) {
    const at = [0], W = 330;
    while (x.length - at[at.length - 1] > PART) {
      const a = at[at.length - 1]; let best = a + PART, low = Infinity;
      for (let c = a + PART; c > a + PART * 0.6; c -= W) { let e = 0; for (let k = c - W; k < c + W; k++) e += (x[k] || 0) ** 2; if (e < low) { low = e; best = c; } }
      at.push(best);
    }
    return [...at, x.length];
  }
  const rms = (x) => { let s = 0; for (const v of x) s += v * v; return Math.sqrt(s / Math.max(1, x.length)); };
  /** buffer: what you said. voice: one from load(). Gives { x, rate }, as long as what went in. stop(): true when it's no longer wanted. */
  async function change(buffer, voice, told = () => {}, stop = () => false) {
    const c = await team((v) => told('load', v)); if (stop()) return null;
    const x = await plain(buffer), env = quiet(x), to = new Float32Array(voice.tone);
    for (let i = 0; i < x.length; i++) x[i] *= env[i];
    const said = x.filter((_, i) => env[i] > 0.9), from = await c.all[0].ask('tone', { x: said.length > RATE ? said.slice(0, RATE * 20) : x.slice() });
    const cut = cuts(x), n = cut.length - 1, out = new Float32Array(x.length), FADE = HOP * 2; let next = 0, done = 0, checked = !c.gpu;
    told('work', 0);
    const one = async (w, i) => {
      const part = new Float32Array(PART + SIDE * 2); // every piece is the same size, so the graphics chip only has to get ready once
      for (let k = 0; k < part.length; k++) part[k] = x[cut[i] - SIDE + k] || 0;
      const y = await late(w.ask('swap', { x: part.slice(), from, to }), c.gpu ? 40000 : 400000);
      if (!checked && rms(part) > 0.01) { // the first time, make sure this graphics chip gets it right
        const t = await w.ask('tone', { x: y.slice() });
        if (!Number.isFinite(y[y.length >> 1]) || !(rms(y) > 0.001) || !(like(t, to) > like(t, from))) throw new Error('wrong sound');
        checked = true;
      }
      const len = cut[i + 1] - cut[i];
      for (let k = -FADE; k < len + FADE; k++) { // pieces melt into each other
        const at = cut[i] + k; if (at < 0 || at >= out.length) continue;
        const f = Math.min(1, (k + FADE) / (2 * FADE), (len + FADE - k) / (2 * FADE)), edge = (i === 0 && k < FADE && k < len - FADE) || (i === n - 1 && k >= len - FADE && (k >= FADE || i === 0));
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
    const as = (d, r) => { const b = new AudioBuffer({ length: d.length, numberOfChannels: 1, sampleRate: r }); b.copyToChannel(d, 0); return b; };
    const mine = await plain(buffer, FULL), other = await plain(as(out, RATE), FULL), env2 = new Float32Array(mine.length);
    for (let i = 0; i < mine.length; i++) { env2[i] = env[Math.min(env.length - 1, i >> 1)]; mine[i] *= env2[i]; }
    const loud = rms(mine), made = crew ? await crew.all[0].ask('finish', { x: mine, y: other, eq: voice.eq || new Array(14).fill(0) }) : other;
    const y = made.length === mine.length ? made : Float32Array.from(mine, (_, i) => made[i] || 0), k = loud / (rms(y) || 1); let peak = 0;
    for (let i = 0; i < y.length; i++) { y[i] *= k * env2[i]; peak = Math.max(peak, Math.abs(y[i])); }
    if (peak > 0.97) for (let i = 0; i < y.length; i++) y[i] *= 0.97 / peak;
    return { x: y, rate: FULL };
  }
  /** Frees the memory when nothing has been changed for a while. */
  const rest = () => { crew?.all.forEach((w) => w.quit()); crew = null; };
  return { load, change, rest, get voices() { return voices; }, get gpu() { return crew?.gpu; } };
}
