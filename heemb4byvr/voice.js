// heemb4by VR – listening: works out how a mouth should move from the sound of a voice, and records from the microphone.
// A mouth is { o: how far open, w: how wide (ee), r: how round (oo), t: teeth together (s, f) }, each 0 to 1.
const N = 1024;
const cos = new Float32Array(N / 2), sin = new Float32Array(N / 2), win = new Float32Array(N), flip = new Uint16Array(N);
for (let i = 0; i < N / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / N); sin[i] = Math.sin(2 * Math.PI * i / N); }
for (let i = 0; i < N; i++) { win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N); let r = 0; for (let b = 0; b < 10; b++) r |= (i >> b & 1) << (9 - b); flip[i] = r; }
const re = new Float32Array(N), im = new Float32Array(N);
function fft() {
  for (let s = 2; s <= N; s *= 2) for (let i = 0, h = s / 2, k = N / s; i < N; i += s) for (let j = 0; j < h; j++) {
    const a = i + j, b = a + h, c = cos[j * k], d = sin[j * k], x = re[b] * c + im[b] * d, y = im[b] * c - re[b] * d;
    re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
  }
}
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
// how loud (dB) each sound is in four ranges, low to high, and the mouth it's made with: open, wide, round
const SOUNDS = [
  [-11, -2, -6, -17, 1, 0, 0],       // ah
  [-5.5, -4, -8, -10, 0.8, 0.35, 0], // a
  [-5, -3.5, -12, -9, 0.6, 0.5, 0],  // eh
  [-2, -28, -30, -6, 0.22, 1, 0],    // ee
  [-5, -3, -13, -16, 0.6, 0, 0.75],  // oh
  [-12, -1, -13, -17, 0.8, 0, 0.45], // aw
  [-2, -20, -7, -10, 0.22, 0, 1],    // oo
  [-7, -3, -8, -17, 0.6, 0.1, 0],    // uh
  [0, -14, -17, -28, 0, 0, 0],       // mm
  [0, -14, -29, -22, 0.12, 0.2, 0],  // nn
];
/** What a moment of sound is made of: loudness in dB, and how open, wide, round and hissy it sounds. */
export function hear(x, at, rate) {
  let e = 0;
  for (let i = 0; i < N; i++) { const v = x[at + i] || 0; e += v * v; re[flip[i]] = v * win[i]; im[i] = 0; }
  const db = 10 * Math.log10(e / N + 1e-10);
  if (db < -70) return { db, open: 0, wide: 0, round: 0, hiss: 0 };
  fft();
  const band = (a, b) => { let s = 0; for (let k = Math.max(1, Math.round(a * N / rate)); k < Math.min(N / 2, b * N / rate); k++) s += re[k] * re[k] + im[k] * im[k]; return s + 1e-12; };
  const low = band(100, 480), mid = band(480, 1100), up = band(1100, 1750), front = band(1750, 3500), all = low + mid + up + front;
  const f = [low, mid, up, front].map((v) => Math.max(-30, 10 * Math.log10(v / all)));
  // the nearest sounds decide together
  let sum = 1e-9, open = 0, wide = 0, round = 0;
  for (const [a, b, c, d, o, w, r] of SOUNDS) {
    const k = Math.exp(-((f[0] - a) ** 2 + (f[1] - b) ** 2 + (f[2] - c) ** 2 + (f[3] - d) ** 2) / 60);
    sum += k; open += k * o; wide += k * w; round += k * r;
  }
  return { db, open: open / sum, wide: wide / sum, round: round / sum, hiss: clamp((10 * Math.log10(band(4200, 9500) / all) + 3) / 8) };
}
function shape(h, loud) { // loud: 0 quiet .. 1 as loud as this voice gets
  const talk = loud * (1 - h.hiss);
  return [talk * h.open, clamp(loud * 1.4) * h.wide * (1 - h.hiss), clamp(loud * 1.4) * h.round * (1 - h.hiss), clamp(loud * 1.6) * h.hiss];
}
const RATE = 60; // looks at the sound this many times a second
/** The whole mouth track of a sound: 4 numbers for every 1/60 second. */
export function mouthTrack(buffer) {
  const x = new Float32Array(buffer.length), chans = buffer.numberOfChannels;
  for (let c = 0; c < chans; c++) { const d = buffer.getChannelData(c); for (let i = 0; i < x.length; i++) x[i] += d[i] / chans; }
  const n = Math.max(1, Math.ceil(buffer.duration * RATE)), heard = [];
  for (let i = 0; i < n; i++) heard.push(hear(x, Math.max(0, Math.round((i + 0.5) / RATE * buffer.sampleRate - N / 2)), buffer.sampleRate));
  const levels = heard.map((h) => h.db).sort((a, b) => a - b), top = levels[Math.floor((n - 1) * 0.96)], floor = Math.max(top - 32, levels[Math.floor((n - 1) * 0.08)] + 6);
  const out = new Float32Array(n * 4);
  if (top < -55 || top - floor < 3 && top < -40) return { rate: RATE, n, data: out }; // silence
  heard.forEach((h, i) => { const s = shape(h, clamp((h.db - Math.min(floor, top - 12)) / (top - Math.min(floor, top - 12)))); for (let k = 0; k < 4; k++) out[i * 4 + k] = s[k]; });
  // a mouth can't jump: it opens fast and closes a little slower
  for (let k = 0; k < 4; k++) for (let i = 1; i < n; i++) { const p = out[(i - 1) * 4 + k], v = out[i * 4 + k]; out[i * 4 + k] = p + (v - p) * (v > p ? 0.62 : 0.42); }
  return { rate: RATE, n, data: out };
}
/** The mouth at a time, averaged over one picture of the animation. */
export function mouthAt(track, t, span) {
  const a = Math.floor(t * RATE), b = Math.max(a + 1, Math.floor((t + span) * RATE));
  if (b <= 0 || a >= track.n) return null;
  const s = [0, 0, 0, 0]; let n = 0;
  for (let i = Math.max(0, a); i < Math.min(track.n, b); i++, n++) for (let k = 0; k < 4; k++) s[k] += track.data[i * 4 + k];
  return n ? { o: s[0] / n, w: s[1] / n, r: s[2] / n, t: s[3] / n } : null;
}

/* ---------- the microphone. It's only on while something is being recorded. */
const TAP = 'registerProcessor("tap", class extends AudioWorkletProcessor { constructor() { super(); this.b = new Float32Array(2048); this.n = 0; } process(i) { const c = i[0][0]; if (c) { if (!this.n) this.t = currentTime; this.b.set(c, this.n); this.n += c.length; if (this.n >= 2048) { this.port.postMessage({ t: this.t, x: this.b.slice() }); this.n = 0; } } return true; } });';
export async function openMic(ac, ready = null) { // ready: a microphone that's already on, because you're talking to friends
  if (!ready && !navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('no microphone'), { name: 'NotFoundError' });
  const stream = ready || await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: false, channelCount: 1 } });
  const nodes = []; let start = null, mark = null, closed = false;
  const chunks = [], got = (t, x) => { if (start === null) start = t; chunks.push(x); };
  const close = () => { closed = true; for (const n of nodes) { try { n.disconnect(); } catch { /* fine */ } } for (const t of stream.getTracks()) t.stop(); };
  try {
    await ac.resume?.();
    const src = ac.createMediaStreamSource(stream), an = ac.createAnalyser(), mute = ac.createGain();
    an.fftSize = 2048; mute.gain.value = 0; mute.connect(ac.destination); src.connect(an); nodes.push(src, an, mute);
    let tap;
    if (ac.audioWorklet) {
      const url = URL.createObjectURL(new Blob([TAP], { type: 'text/javascript' }));
      await ac.audioWorklet.addModule(url); URL.revokeObjectURL(url);
      tap = new AudioWorkletNode(ac, 'tap'); tap.port.onmessage = (e) => { if (!closed) got(e.data.t, e.data.x); };
    } else {
      tap = ac.createScriptProcessor(2048, 1, 1); tap.onaudioprocess = (e) => { if (!closed) got(e.playbackTime - 4096 / ac.sampleRate, e.inputBuffer.getChannelData(0).slice()); };
    }
    src.connect(tap); tap.connect(mute); nodes.push(tap);
    const now = new Float32Array(2048), was = [0, 0, 0, 0]; let peak = -34;
    const late = clamp(stream.getAudioTracks()[0].getSettings?.().latency || 0.03, 0, 0.12);
    return {
      close,
      /** This moment is the first picture of the recording. */
      mark() { mark = ac.currentTime + late; },
      /** How the mouth should be right now. */
      live() {
        an.getFloatTimeDomainData(now);
        const h = hear(now, 1024, ac.sampleRate);
        peak = Math.max(-40, h.db, peak - 0.03);
        const s = shape(h, h.db < -52 ? 0 : clamp((h.db - peak + 26) / 24));
        for (let k = 0; k < 4; k++) was[k] += (s[k] - was[k]) * (s[k] > was[k] ? 0.6 : 0.35);
        return { o: was[0], w: was[1], r: was[2], t: was[3] };
      },
      /** Stops, and returns what was said since mark() as a sound. null: nothing was heard. */
      take(seconds = Infinity) {
        close();
        if (mark === null || start === null) return null;
        const all = new Float32Array(chunks.reduce((a, c) => a + c.length, 0)); let p = 0;
        for (const c of chunks) { all.set(c, p); p += c.length; }
        const from = Math.max(0, Math.round((mark - start) * ac.sampleRate)), x = all.slice(from, Math.min(all.length, from + Math.ceil(Math.min(seconds, 3600) * ac.sampleRate)));
        let top = 0; for (const v of x) top = Math.max(top, Math.abs(v));
        if (x.length < ac.sampleRate * 0.15 || top < 0.006) return null;
        const k = clamp(0.85 / top, 1, 12); for (let i = 0; i < x.length; i++) x[i] = Math.max(-1, Math.min(1, x[i] * k)); // a quiet voice gets turned up
        const buffer = ac.createBuffer(1, x.length, ac.sampleRate); buffer.copyToChannel(x, 0);
        return { buffer, blob: wav(x, ac.sampleRate) };
      },
    };
  } catch (e) { close(); throw e; }
}
export function wav(x, rate) {
  const b = new ArrayBuffer(44 + x.length * 2), v = new DataView(b), s = (at, t) => [...t].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  s(0, 'RIFF'); v.setUint32(4, 36 + x.length * 2, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, x.length * 2, true);
  for (let i = 0; i < x.length; i++) v.setInt16(44 + i * 2, x[i] * 32767, true);
  return new Blob([b], { type: 'audio/wav' });
}
