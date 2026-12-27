// heemb4by VR – keeping one scene the same for everyone in a session.
// Several times a second this looks for what changed here and sends just that. Whoever made the session
// keeps the order of things; everything else is "the last change wins". Drawings travel as the pixels
// that changed, so two people can draw on the same layer without wiping each other's lines.
import { createNet } from './net.js';

const squeeze = async (u, how, dir) => new Uint8Array(await new Response(new Blob([u]).stream().pipeThrough(new (dir ? CompressionStream : DecompressionStream)(how))).arrayBuffer());
const pack = (u) => squeeze(u, 'deflate-raw', true), unpack = (u) => squeeze(u, 'deflate-raw', false);

/** A: what the app lets this file see and do. See the bottom of app.js. */
export function createShare(A) {
  const { proj } = A;
  const share = { guest: false, on: false, recAll: true, riders: new Map(), cost: 0 };
  let seen = new Map(), known = {}, mine = {}, waiting = new Map(), files = new Map(), wantFiles = new Map(), sentFiles = new Map();
  let base = new Map(), jobs = new Map(), revs = new Map(), projId = null, own = null, hear = 0, lastPoll = 0, fullPoll = 0, cur = null, wasPlaying = false, inbox = [], loaded = false, epoch = 0;

  const net = createNet({
    name: A.name, toast: A.toast,
    changed: () => { share.on = net.state === 'on'; A.changed(); },
    ask: (w) => A.asked(w),
    joined: (who) => { A.toast(`${net.people.get(who)?.name || 'A friend'} joined`); if (net.host() && who) greet(who); A.changed(); },
    left: (who) => { A.personGone(who); setRider(who, ''); A.changed(); },
    welcome: () => begin(),
    message: (who, m, bins) => { if (!share.guest && !net.host()) return; m.who = who; if (busyLoading && m.t !== 'reset') { late.push([m, bins]); return; } take(m, bins); },
    live: (who, buf) => A.person(who, buf),
    ended: async (why, was, wasHost) => {
      if (why) A.toast(why);
      share.on = false; clear();
      for (const who of [...share.riders.keys()]) setRider(who, '');
      if (share.guest) { share.guest = false; const id = own; own = null; await A.backToMine(id); }
      A.changed();
    },
  });
  share.net = net;
  let busyLoading = false, late = [];
  function clear() { epoch++; seen = new Map(); known = {}; mine = {}; waiting = new Map(); files = new Map(); wantFiles = new Map(); sentFiles = new Map(); base = new Map(); jobs = new Map(); revs = new Map(); inbox = []; cur = null; loaded = false; projId = proj.id; }

  /* ---------- what there is to share */
  const refs = new WeakMap(); let refN = 0;
  const ref = (o) => { if (!o) return 0; let n = refs.get(o); if (!n) refs.set(o, (n = ++refN)); return n; };
  const j = JSON.stringify;
  const layerOut = (l) => { const o = { ...l }; return o; };
  function* small() { // cheap to look at, so it's looked at often
    yield ['meta', j([proj.name, proj.W, proj.H, proj.fps]), () => ({ name: proj.name, W: proj.W, H: proj.H, fps: proj.fps })];
    yield ['draw', j(proj.draw), () => proj.draw];
    yield ['env', j(proj.env), () => proj.env];
    for (const l of proj.layers) yield [`l:${l.id}`, j(l), () => layerOut(l)];
    for (const m of A.models) {
      if (m.live === true) { yield [`m:${m.id}`, null]; continue; } // someone's inside; where it stood is told when they hop out
      const T = A.modelOut(m); yield [`m:${m.id}`, j(T), () => ({ ...T, files: (m.files || []).map((f, i) => ({ name: f.name, id: `${m.id}/${i}` })) })];
    }
    for (const c of A.cams) { const v = A.camOut(c); yield [`c:${c.id}`, j(v), () => v]; }
    for (const L of A.lights) { const v = A.lightOut(L); yield [`i:${L.id}`, j(v), () => v]; }
    for (const md of proj.media) if (proj.layers.some((l) => l.media?.id === md.id)) yield [`d:${md.id}`, md.kind, () => ({ kind: md.kind, name: md.name, file: `md/${md.id}` })];
    for (const [lid, s] of A.mediaSheets) yield [`x:${lid}`, `${ref(s.anchor)},${ref(s.xf)}`, () => ({ media: s.mediaId, id: s.id, anchor: s.anchor, xf: s.xf || null, homeXf: s.homeXf || null })];
  }
  function* frame(f) {
    yield [`f:${f.id}`, `${ref(f.cam)},${f.camId}`, () => ({ cam: f.cam, camId: f.camId })];
    for (const mid in f.poses) yield [`p:${f.id}:${mid}`, ref(f.poses[mid]), () => f.poses[mid], true];
    for (const s of f.sheets) yield [`s:${f.id}:${s.id}`, `${ref(s.anchor)},${ref(s.xf)},${s.layerId}`, () => ({ layerId: s.layerId, anchor: s.anchor, xf: s.xf || null })];
  }

  /* ---------- sending */
  const poseOut = (p) => { const n = p[0].length, a = new Float32Array(p.length * n); p.forEach((v, i) => a.set(v, i * n)); return a.buffer; };
  const poseIn = (b) => { const a = new Float32Array(b), out = []; for (let i = 0; i < a.length; i += 7) out.push([...a.subarray(i, i + 7)].map((v) => Math.round(v * 1e5) / 1e5)); return out; };
  function item(k, v, isPose, bins) { if (isPose) { bins.push(poseOut(v)); return [k, { $p: bins.length - 1 }]; } return [k, v]; }
  /** Looks for changes. everything: also in frames you're not looking at. */
  function poll(everything) {
    const set = [], bins = [], del = [], there = everything ? new Set() : null;
    const look = (it) => {
      for (const [k, sig, make, isPose] of it) {
        there?.add(k);
        if (sig === null || seen.get(k) === sig) continue;
        seen.set(k, sig); set.push(item(k, make(), isPose, bins)); hold(k);
        if (k[0] === 'm' || k[0] === 'd') offer(k);
      }
    };
    look(small());
    const f = A.curFrame();
    if (everything) for (const x of proj.frames) look(frame(x)); else if (f) look(frame(f));
    if (everything) for (const k of seen.keys()) if (!there.has(k) && !waiting.has(k)) { seen.delete(k); del.push(k); hold(k); if (k[0] === 's') { const id = k.split(':')[2]; base.delete(id); revs.delete(id); } }
    if (set.length || del.length) out({ t: 'set', set, del }, bins);
    order('frames', proj.frames.map((x) => x.id)); order('layers', proj.layers.map((x) => x.id));
    for (const x of everything ? proj.frames : f ? [f] : []) for (const s of x.sheets) if (revs.get(s.id) !== (s.rev || 0)) ink(x, s);
  }
  /* a guest's own change counts until the host has confirmed it, so an older one coming in doesn't flicker it back */
  const held = new Map();
  function hold(k) { if (share.guest) held.set(k, (held.get(k) || 0) + 1); }
  const out = (m, bins) => net.all(m, bins);

  function order(what, now) {
    const was = known[what];
    if (was && was.length === now.length && was.every((id, i) => id === now[i])) return;
    known[what] = now;
    if (net.host()) { out({ t: 'order', what, all: now }); return; }
    if (!was) return;
    const a = new Set(was), b = new Set(now), add = now.map((id, i) => ({ id, after: now[i - 1] || null })).filter((x) => !a.has(x.id)), del = was.filter((id) => !b.has(id));
    const p = (mine[what] ||= { add: [], del: new Set() }); p.add.push(...add); del.forEach((id) => { p.del.add(id); p.add = p.add.filter((x) => x.id !== id); });
    out({ t: 'reorder', what, add, del, all: add.length || del.length ? null : now });
  }
  const insert = (list, add) => { for (const x of add) if (!list.includes(x.id)) list.splice(x.after === null ? 0 : (list.indexOf(x.after) + 1 || list.length), 0, x.id); return list; };

  /** Sends the pixels of a drawing that changed since everyone last had it. One at a time per drawing. */
  function ink(f, s) {
    const rev = s.rev || 0; revs.set(s.id, rev);
    queue(s.id, async () => {
      if (A.drawing(s)) { revs.delete(s.id); return; } // still being drawn: next time
      const c = s.canvas, w = c.width, h = c.height, now = c.getContext('2d').getImageData(0, 0, w, h).data, old = base.get(s.id) ? await unpack(base.get(s.id)) : null;
      const n32 = new Uint32Array(now.buffer), o32 = old ? new Uint32Array(old.buffer) : null;
      let x0 = w, y0 = h, x1 = -1, y1 = -1;
      for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (n32[i] !== (o32 ? o32[i] : 0)) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 < 0) { if (!old) base.set(s.id, await pack(new Uint8Array(now.buffer))); return; }
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1, u = new Uint8Array(bw * bh * 5), px = new Uint32Array(u.buffer, 0, bw * bh);
      for (let y = 0, k = 0; y < bh; y++) for (let x = 0, i = (y + y0) * w + x0; x < bw; x++, i++, k++) if (n32[i] !== (o32 ? o32[i] : 0)) { px[k] = n32[i]; u[bw * bh * 4 + k] = 1; }
      const z = await pack(u); base.set(s.id, await pack(new Uint8Array(now.buffer)));
      out({ t: 'ink', f: f.id, s: s.id, at: [x0, y0, bw, bh] }, [z]);
    });
  }
  function queue(id, fn) { const e = epoch, p = (jobs.get(id) || Promise.resolve()).then(() => (e === epoch ? fn() : null)).catch((x) => console.warn('ink', x)); jobs.set(id, p); return p; }
  async function inkIn(m, z) {
    const f = proj.frames.find((x) => x.id === m.f), s = f?.sheets.find((x) => x.id === m.s);
    if (!s) { if ((m.tries = (m.tries || 0) + 1) < 40) setTimeout((e) => { if (e === epoch) queue(m.s, () => inkIn(m, z)); }, 150, epoch); return; }
    if (A.drawing(s)) { await new Promise((r) => setTimeout(r, 60)); return inkIn(m, z); } // not under your pen; right after
    const [x0, y0, bw, bh] = m.at, u = await unpack(new Uint8Array(z)), px = new Uint32Array(u.buffer, 0, bw * bh), mask = u.subarray(bw * bh * 4), c = s.canvas, w = c.width, g = c.getContext('2d');
    const old = base.get(s.id) ? await unpack(base.get(s.id)) : new Uint8Array(w * c.height * 4), o32 = new Uint32Array(old.buffer);
    if (A.drawing(s)) { await new Promise((r) => setTimeout(r, 60)); return inkIn(m, z); }
    const img = g.getImageData(x0, y0, bw, bh), i32 = new Uint32Array(img.data.buffer);
    for (let y = 0, k = 0; y < bh; y++) for (let x = 0, i = (y + y0) * w + x0; x < bw; x++, i++, k++) if (mask[k]) { i32[k] = px[k]; o32[i] = px[k]; }
    g.putImageData(img, x0, y0); base.set(s.id, await pack(old));
    const clean = revs.get(s.id) === (s.rev || 0); A.touch(f, s); if (clean) revs.set(s.id, s.rev);
  }

  /* ---------- models, sounds and pictures travel once, in the background */
  function bytesOf(id) {
    if (files.has(id)) return files.get(id);
    if (id.startsWith('md/')) return proj.media.find((m) => m.id === id.slice(3))?.blob;
    const [mid, i] = id.split('/'); return A.models.find((m) => m.id === mid)?.files?.[+i]?.data;
  }
  function offer(k) { for (const seat of net.seats()) sendFiles(seat, k); }
  async function sendFiles(seat, k) {
    const ids = k[0] === 'd' ? [`md/${k.slice(2)}`] : (A.models.find((m) => m.id === k.slice(2))?.files || []).map((_, i) => `${k.slice(2)}/${i}`);
    for (const id of ids) {
      const tag = `${seat}|${id}`; if (sentFiles.has(tag)) continue; sentFiles.set(tag, 1);
      const b = bytesOf(id); if (!b) { sentFiles.delete(tag); continue; }
      net.fileTo(seat, { t: 'file', id }, [b instanceof Blob ? await b.arrayBuffer() : b]);
    }
  }
  function fileIn(m, b, who) {
    files.set(m.id, b); sentFiles.set(`${who}|${m.id}`, 1);
    if (net.host()) for (const seat of net.seats()) if (seat !== who && !sentFiles.has(`${seat}|${m.id}`)) { sentFiles.set(`${seat}|${m.id}`, 1); net.fileTo(seat, { t: 'file', id: m.id }, [b]); }
    for (const [k, v] of [...waiting]) tryBig(k, v);
    A.changed();
  }
  async function tryBig(k, v) {
    const need = k[0] === 'd' ? [v.file] : v.files.map((f) => f.id);
    if (!need.every((id) => files.has(id))) { waiting.set(k, v); return; }
    if (v.$busy) return; v.$busy = true; waiting.set(k, v);
    const e = epoch;
    try {
      if (k[0] === 'd') await A.mediaIn(k.slice(2), v, new Blob([files.get(v.file)]));
      else await A.modelIn(k.slice(2), v, v.files.map((f) => ({ name: f.name, data: files.get(f.id) })), () => e !== epoch || waiting.get(k)?.$gone);
    } catch (x) { console.warn('share', k, x); A.toast(`Couldn't load ${v.name}`); }
    if (e !== epoch) return;
    const last = waiting.get(k); waiting.delete(k); for (const id of need) files.delete(id);
    if (last?.$gone) return;
    if (last !== v) { apply(k, last); } // it was moved while it loaded
    A.settle({ scene: true, layers: k[0] === 'd' }); fresh.add(k); learn(); share.retrySpare();
  }
  share.loading = () => waiting.size;

  /* ---------- receiving */
  function take(m, bins) {
    if (m.t === 'file') { fileIn(m, bins[0], m.who); return; }
    if (m.t === 'ink') { queue(m.s, () => { if (net.host()) net.all({ t: 'ink', f: m.f, s: m.s, at: m.at }, bins, m.who); return inkIn(m, bins[0]); }); return; }
    if (m.t === 'reset') { restart(); return; }
    if (m.t === 'ok') { for (const k of m.k) { const n = held.get(k) - 1; if (n > 0) held.set(k, n); else held.delete(k); } return; }
    if (m.t === 'go' || m.t === 'play' || m.t === 'rec' || m.t === 'recstop' || m.t === 'recask') { if (net.host()) net.all({ ...m, who: undefined }, [], m.who); event(m); return; }
    inbox.push([m, bins]); if (!A.holding()) drain();
  }
  /** Puts in everything that came. Runs between pictures, never in the middle of one. */
  function drain() {
    if (!inbox.length) return;
    if (loaded) { order('frames', proj.frames.map((x) => x.id)); order('layers', proj.layers.map((x) => x.id)); } // anything you added a moment ago is spoken for first
    const list = inbox; inbox = []; const what = {};
    for (const [m, bins] of list) {
      if (m.t === 'set') {
        if (net.host()) { net.to(m.who, { t: 'ok', k: [...m.set.map((x) => x[0]), ...m.del] }); net.all({ t: 'set', set: m.set, del: m.del }, bins, m.who); }
        for (const [k, v] of m.set) { if (held.has(k)) continue; apply(k, v && v.$p !== undefined ? poseIn(bins[v.$p]) : v, what); }
        for (const k of m.del) { if (held.has(k)) continue; remove(k, what); }
      } else if (m.t === 'order') { // the host's list, plus what you just added yourself
        const p = mine[m.what] ||= { add: [], del: new Set() }, there = new Set(m.all);
        p.add = p.add.filter((x) => !there.has(x.id)); for (const id of [...p.del]) if (!there.has(id)) p.del.delete(id);
        reorder(m.what, insert(m.all.filter((id) => !p.del.has(id)), p.add), what);
      } else if (m.t === 'reorder') {
        const now = proj[m.what].map((x) => x.id), gone = new Set(m.del);
        reorder(m.what, m.all && m.all.length === now.length && m.all.every((id) => now.includes(id)) ? m.all : insert(now.filter((id) => !gone.has(id)), m.add), what); known[m.what] = null;
      } else if (m.t === 'ready') { loaded = true; what.all = true; }
    }
    A.settle(what); learn(what.all); if (what.all) { cur = A.curFrame()?.id; A.ready(); }
  }
  function reorder(what, ids, did) {
    const at = new Map(proj[what].map((x) => [x.id, x])), next = ids.map((id) => at.get(id) || (what === 'frames' ? A.blankFrame(id, spare.get(`f:${id}`)) : { id, name: 'Layer', visible: true, opacity: 1, ...spare.get(`l:${id}`) }));
    for (const id of ids) { spare.delete(`f:${id}`); spare.delete(`l:${id}`); }
    if (!next.length) return;
    const here = A.curFrame()?.id, same = next.length === proj[what].length && next.every((x, i) => x === proj[what][i]);
    if (same) return;
    proj[what] = next; known[what] = ids; did[what] = true; A.structure(what, here);
    for (const [k, v] of [...spare]) if (/^[ps]:/.test(k) && at.size !== next.length) { spare.delete(k); apply(k, v, did); }
  }
  const spare = new Map(); // something that arrived just before the thing it belongs to
  let apply = function (k, v, did = {}) {
    const [kind, id, id2] = k.split(':');
    if (A.busyWith(id) && 'mic'.includes(kind)) { seen.delete(k); return; } // it's in your hands right now: yours goes out next
    if (k === 'meta') { const size = proj.W !== v.W || proj.H !== v.H; Object.assign(proj, v); did.meta = true; if (size) did.size = true; } else if (k === 'draw') { Object.assign(proj.draw, v); did.frame = true; } else if (k === 'env') { for (const x in proj.env) if (!(x in v)) delete proj.env[x]; Object.assign(proj.env, v); did.env = did.scene = true; } else if (kind === 'l') { const l = proj.layers.find((x) => x.id === id); if (!l) spare.set(k, v); else { for (const x in l) if (!(x in v)) delete l[x]; Object.assign(l, v); did.layers = true; } } else if (kind === 'f') { const f = proj.frames.find((x) => x.id === id); if (!f) spare.set(k, v); else { f.cam = v.cam; f.camId = v.camId; f.thumbDirty = true; } } else if (kind === 'p') { const f = proj.frames.find((x) => x.id === id); if (!f) spare.set(k, v); else { f.poses[id2] = v; f.thumbDirty = true; did.frame = true; } } else if (kind === 's') { const f = proj.frames.find((x) => x.id === id); if (!f) spare.set(k, v); else { A.sheetIn(f, id2, v); did.frame = true; if (!revs.has(id2)) revs.set(id2, f.sheets.find((s) => s.id === id2)?.rev || 0); } } else if (kind === 'x') { A.mediaSheetIn(id, v) || spare.set(k, v); did.frame = true; } else if (kind === 'c') { A.camIn(id, v); did.scene = true; } else if (kind === 'i') { A.lightIn(id, v); did.scene = true; } else if (kind === 'd') { if (!proj.media.some((m) => m.id === id)) { waiting.set(k, v); tryBig(k, v); } } else if (kind === 'm') {
      if (waiting.has(k)) { const old = waiting.get(k); waiting.set(k, old.$busy ? v : v); if (!old.$busy) tryBig(k, v); } else if (A.models.some((m) => m.id === id)) { A.modelSet(id, v); did.scene = did.frame = true; } else { waiting.set(k, v); tryBig(k, v); }
    }
    did.any = true;
  };
  function remove(k, did) {
    const [kind, id, id2] = k.split(':'), f = proj.frames.find((x) => x.id === id);
    seen.delete(k); spare.delete(k);
    if (waiting.has(k)) { waiting.get(k).$gone = true; waiting.set(k, { ...waiting.get(k), $gone: true }); if (!waiting.get(k).$busy) waiting.delete(k); return; }
    if (kind === 'p' && f) { delete f.poses[id2]; f.thumbDirty = true; did.frame = true; } else if (kind === 's' && f) { A.sheetGone(f, id2); base.delete(id2); revs.delete(id2); did.frame = true; } else if (kind === 'm') { A.modelGone(id); did.scene = true; } else if (kind === 'c') { A.camGone(id); did.scene = true; } else if (kind === 'i') { A.lightGone(id); did.scene = true; } else if (kind === 'x') { A.mediaSheetGone(id); did.frame = true; }
  }
  share.retrySpare = () => { for (const [k, v] of [...spare]) if (k[0] === 'x') { spare.delete(k); apply(k, v, {}); } };
  /** Everything as it is right now counts as already shared. */
  function learn(all = false) {
    const touched = (it) => { for (const [k, sig] of it) if (sig !== null && !held.has(k)) seen.set(k, sig); };
    if (!all) return touchHost(touched);
    fresh.clear();
    touched(small()); for (const f of proj.frames) touched(frame(f));
    known.frames = proj.frames.map((x) => x.id); known.layers = proj.layers.map((x) => x.id);
  }
  /* your own changes from the same moment still have to go out, so only what came in is marked */
  function touchHost(touched) { if (!fresh.size) return; const deep = [...fresh].some((k) => /^[fps]:/.test(k)); touched((function* () { for (const it of small()) if (fresh.has(it[0])) yield it; if (deep) for (const f of proj.frames) for (const it of frame(f)) if (fresh.has(it[0])) yield it; })()); fresh.clear(); }
  const fresh = new Set(), applyRaw = apply;
  apply = function (k, v, did) { fresh.add(k); applyRaw(k, v, did); };

  /* ---------- starting */
  async function begin() { // you joined: your own project is put away, theirs comes in
    const first = !share.guest;
    share.guest = true; busyLoading = true; late = [];
    try { if (first) own = await A.putAway(); A.blank(`shared-${net.code}`); clear(); held.clear(); } finally { busyLoading = false; }
    A.changed(); const l = late; late = []; for (const [m, b] of l) take(m, b);
  }
  function restart() { A.blank(`shared-${net.code}`); clear(); held.clear(); spare.clear(); A.toast('Your friend opened another project'); }
  /** Sends a newcomer everything. */
  function greet(who) {
    const set = [], bins = [], big = [];
    const look = (it) => { for (const [k, sig, make, isPose] of it) { if (!make) { const m = A.models.find((x) => `m:${x.id}` === k); if (m) set.push([k, { ...A.modelOut(m), files: (m.files || []).map((f, i) => ({ name: f.name, id: `${m.id}/${i}` })) }]); big.push(k); continue; } set.push(item(k, make(), isPose, bins)); if (k[0] === 'm' || k[0] === 'd') big.push(k); } };
    net.to(who, { t: 'order', what: 'layers', all: proj.layers.map((x) => x.id) }); net.to(who, { t: 'order', what: 'frames', all: proj.frames.map((x) => x.id) });
    look(small()); for (const f of proj.frames) look(frame(f));
    net.to(who, { t: 'set', set, del: [] }, bins);
    net.to(who, { t: 'go', f: A.curFrame()?.id }); net.to(who, { t: 'ready' });
    for (const tag of [...sentFiles.keys()]) if (tag.startsWith(`${who}|`)) sentFiles.delete(tag);
    for (const k of big) sendFiles(who, k);
    for (const f of proj.frames) for (const s of f.sheets) queue(s.id, async () => { // the drawing as everyone else already has it; newer lines follow by themselves
      if (!base.get(s.id)) { while (A.drawing(s)) await new Promise((r) => setTimeout(r, 60)); base.set(s.id, await pack(new Uint8Array(s.canvas.getContext('2d').getImageData(0, 0, s.canvas.width, s.canvas.height).data.buffer))); revs.set(s.id, s.rev || 0); }
      const u = await unpack(base.get(s.id)), n = u.length / 4, all = new Uint8Array(n * 5); all.set(u); const px = new Uint32Array(u.buffer); let any = false;
      for (let i = 0; i < n; i++) if (px[i]) { all[n * 4 + i] = 1; any = true; }
      if (any) net.to(who, { t: 'ink', f: f.id, s: s.id, at: [0, 0, s.canvas.width, s.canvas.height] }, [await pack(all)]);
    });
    if (!loaded) { loaded = true; cur = A.curFrame()?.id; for (const it of small()) if (it[1] !== null) seen.set(it[0], it[1]); for (const f of proj.frames) for (const it of frame(f)) seen.set(it[0], it[1]); known.frames = proj.frames.map((x) => x.id); known.layers = proj.layers.map((x) => x.id); }
  }

  /* ---------- the frame you're on, playing, and recording together */
  function event(m) {
    if (m.t === 'go') { const i = proj.frames.findIndex((f) => f.id === m.f); if (i >= 0 && !A.recording()) { cur = m.f; A.show(i); } } else if (m.t === 'play') { const i = proj.frames.findIndex((f) => f.id === m.f); wasPlaying = m.on; if (!A.recording()) A.playing(m.on, i); if (m.f) cur = m.f; } else if (m.t === 'rec') A.recTogether(m, net.lag(net.host() ? m.who : 0) / 2000); else if (m.t === 'recstop') A.recOver(m); else if (m.t === 'recask') A.recAsked();
  }
  share.say = (m) => { if (share.on) net.all(m); };
  function setRider(who, id) {
    const was = share.riders.get(who) || ''; if (was === id) return;
    if (was) A.ride(was, null); if (id) { share.riders.set(who, id); A.ride(id, who); } else share.riders.delete(who);
  }
  share.setRider = setRider;

  /** Called for every picture. Does a little, now and then; never waits for anything. */
  share.tick = (now) => {
    if (!share.on || busyLoading) return;
    const t0 = performance.now();
    if (net.host() && projId !== proj.id) { // another project was opened here
      if (A.switching()) return;
      net.all({ t: 'reset' }); clear(); for (const s of net.seats()) if (net.people.has(s)) greet(s); return;
    }
    if (share.guest && !loaded) { drain(); return; }
    if (inbox.length && !A.holding()) drain();
    if (net.people.size && now - lastPoll > 120 && !A.holding()) {
      lastPoll = now; const full = now - fullPoll > 500; if (full) fullPoll = now;
      if (net.host() && !loaded) { lastPoll = now + 200; } else poll(full);
      const f = A.curFrame()?.id, p = A.isPlaying();
      if (p !== wasPlaying) { wasPlaying = p; cur = f; net.all({ t: 'play', on: p, f }); } else if (!p && !A.recording() && f !== cur) { cur = f; net.all({ t: 'go', f }); }
      share.cost = share.cost * 0.9 + (performance.now() - t0) * 0.1; share.worst = Math.max(share.worst || 0, performance.now() - t0);
    }
  };
  return share;
}
