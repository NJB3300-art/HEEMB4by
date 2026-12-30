// heemb4by VR – big places stay sharp where it matters.
// Everything has a light version that is always there, so the whole place can always be seen. Whatever is close to you
// or to the filming camera gets its full pictures and full shapes back; when you move on, that room goes to what's near then.
import * as THREE from 'three';

const places = new Set(); // one per big model: { object, pics, shapes }
const FOCAL = 1450; // how many dots a headset shows per radian
const inv = new THREE.Matrix4(), at = new THREE.Vector3(), sc = new THREE.Vector3();
let roomTex = 0, roomTris = 0, busy = null, last = 0, turn = 0;
export const setRoom = (tex, tris) => { roomTex = tex; roomTris = tris; };

/* While a model loads its pictures pass by as packed files: those are kept, they're small. */
let passing = null; const make = URL.createObjectURL;
URL.createObjectURL = function (b) { const u = make.call(URL, b); if (passing && b instanceof Blob && !(b.type || '').startsWith('audio')) passing.set(u, b); return u; };
export const watchPictures = () => { passing = new Map(); };
export const packed = (img) => passing?.get(img?.src) || null;
export const stopWatching = () => { passing = null; };

export function addPlace(p) { places.add(p); return p; }
export function dropPlace(object) { for (const p of places) if (p.object === object) { places.delete(p); p.gone = true; p.pics.forEach(soften); } }

/** Distance from a point to the closest of some boxes (6 numbers each), all in the model's own space. */
function nearest(boxes, v) {
  let best = Infinity;
  for (let i = 0; i < boxes.length; i += 6) {
    const x = Math.max(boxes[i] - v.x, 0, v.x - boxes[i + 3]), y = Math.max(boxes[i + 1] - v.y, 0, v.y - boxes[i + 4]), z = Math.max(boxes[i + 2] - v.z, 0, v.z - boxes[i + 5]);
    const d = x * x + y * y + z * z; if (d < best) best = d;
  }
  return Math.sqrt(best);
}
const shown = (o) => { for (; o; o = o.parent) if (!o.visible) return false; return true; };

/** eyes: [{ p: where, focal: dots per radian, min: closest that counts }] */
function plan(eyes) {
  const pics = [], shapes = []; let tris = 0;
  for (const p of places) {
    if (!shown(p.object)) { for (const e of p.pics) e.d = Infinity; continue; }
    p.object.updateWorldMatrix(true, false); inv.copy(p.object.matrixWorld).invert();
    const s = p.object.matrixWorld.getMaxScaleOnAxis() || 1, local = eyes.map((e) => ({ v: at.copy(e.p).applyMatrix4(inv).clone(), focal: e.focal, min: (e.min || 0.35) / s }));
    for (const e of p.pics) {
      e.d = Infinity; let need = 0;
      for (const l of local) for (const a of e.areas) { const d = Math.max(l.min, nearest(a.boxes, l.v)); e.d = Math.min(e.d, d * s); need = Math.max(need, l.focal / (d * a.dense)); }
      if (!e.color) need /= 2;
      let side = e.full; while (side / 2 >= need && side / 2 >= e.low) side /= 2;
      e.want = side; if (side > e.low) pics.push(e);
    }
    for (const g of p.shapes) { g.d = Infinity; for (const l of local) g.d = Math.min(g.d, Math.max(0, nearest(g.boxes, l.v)) * s); tris += g.low * g.n; shapes.push(g); }
  }
  // pictures: the closest first, for as long as there's room
  pics.sort((a, b) => a.d - b.d); let tex = 0;
  for (const e of pics) { while (e.want > e.low && tex + e.bytes(e.want) > roomTex) e.want /= 2; if (e.want > e.low) tex += e.bytes(e.want); }
  // shapes: the same. What you're standing in is always complete
  shapes.sort((a, b) => a.d - b.d); let changed = false;
  for (const g of shapes) {
    const more = (g.full - g.low) * g.n, full = tris + more <= roomTris * (g.d === 0 ? 1.5 : 1);
    if (full) tris += more;
    if (g.isFull !== full) { g.isFull = full; changed = true; g.geometry.setDrawRange(full ? 0 : g.full * 3, (full ? g.full : g.low) * 3); }
  }
  return { pics: pics.filter((e) => e.want > e.now), changed };
}

const all = () => [...places].flatMap((p) => p.pics);
/** Ready-packed pictures hold every size already: another size is just another start. */
function resize(e, side) {
  for (const t of e.list) {
    t.dispose(); let k = 0; while (k < e.mips.length - 1 && Math.max(e.mips[k].width, e.mips[k].height) > side) k++;
    t.mipmaps = e.mips.slice(k); t.image = { ...t.image, width: t.mipmaps[0].width, height: t.mipmaps[0].height }; t.needsUpdate = true;
  }
  e.now = side;
}
/** Back to the light picture, which never left. */
function soften(e) {
  if (e.mips) { if (e.now > e.low) resize(e, e.low); return; }
  for (const s of e.slots) if (s.mat[s.key]?.userData.soft === s.soft) s.mat[s.key] = s.soft;
  e.sharp?.forEach((t) => t.dispose()); e.sharp = null; e.now = e.low;
}
const waiting = []; let hurry = false;
const nextPicture = () => (hurry ? Promise.resolve() : new Promise((r) => waiting.push(r)));
const from = new THREE.Vector2(), strip = new THREE.Texture();
/** One picture to its sharp size. If that fails twice it stays light: never trying forever, never leaving half a picture in memory. */
async function sharpen(e, renderer) {
  const hold = [];
  try { return await unpack(e, renderer, hold); } catch (err) {
    console.warn('picture stays light', err); hold.forEach((x) => (x.close ? x.close() : x.dispose()));
    if ((e.failed = (e.failed || 0) + 1) > 1) { if (e.now > e.low) soften(e); e.full = e.low; }
    return false;
  }
}
async function unpack(e, renderer, hold) {
  const side = e.want;
  // make room: what's furthest goes soft first
  const others = all().filter((x) => x !== e && x.now > x.low); let used = others.reduce((a, x) => a + x.bytes(x.now), 0) + e.bytes(side);
  for (const x of others.sort((a, b) => b.d - a.d)) { if (used <= roomTex) break; if (x.want >= x.now) continue; used -= x.bytes(x.now); soften(x); }
  if (used > roomTex) return false;
  if (e.mips) { resize(e, side); return true; }
  const k = side / Math.max(e.w, e.h), W = Math.max(1, Math.round(e.w * k)), H = Math.max(1, Math.round(e.h * k));
  const raw = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }, o = { ...raw, imageOrientation: e.list[0].flipY ? 'flipY' : 'none' };
  if (k < 1) Object.assign(o, { resizeWidth: W, resizeHeight: H, resizeQuality: 'medium' });
  let b; try { b = await createImageBitmap(e.file, o); } catch { e.full = e.low; return false; } // can't be unpacked again: it stays as it is
  hold.push(b);
  // it goes over in strips, one per picture you see, so nothing stutters
  const t = new THREE.FramebufferTexture(W, H), soft = e.list[0], look = (n, s) => { for (const p of ['wrapS', 'wrapT', 'magFilter', 'minFilter', 'anisotropy', 'colorSpace', 'channel', 'rotation', 'matrixAutoUpdate']) n[p] = s[p]; n.repeat.copy(s.repeat); n.offset.copy(s.offset); n.center.copy(s.center); n.matrix.copy(s.matrix); n.name = s.name; n.userData = { ...s.userData, soft: s }; return n; };
  look(t, soft); t.generateMipmaps = soft.generateMipmaps; t.flipY = false; hold.push(t); renderer.initTexture(t);
  t.generateMipmaps = false; const rows = Math.max(64, Math.floor(1048576 / W)); // about 4 MB at a time
  for (let y = 0; y < H; y += rows) {
    const h = Math.min(rows, H - y), s = await createImageBitmap(b, 0, y, W, h, raw); await nextPicture();
    if (e.place.gone) { s.close(); b.close(); t.dispose(); return false; }
    if (y + h >= H) t.generateMipmaps = soft.generateMipmaps; // the last strip also makes the sizes for further away
    strip.image = s; renderer.copyTextureToTexture(from.set(0, y), strip, t); s.close();
  }
  b.close();
  const sharp = e.list.map((x, i) => { if (!i) return t; const c = look(t.clone(), x); c.generateMipmaps = t.generateMipmaps; c.version = t.version; return c; }), old = e.sharp;
  for (const s of e.slots) s.mat[s.key] = sharp[e.list.indexOf(s.soft)];
  old?.forEach((x) => x.dispose()); e.sharp = sharp; e.now = side;
  return true;
}

/** Call on every picture; it looks around four times a second. Returns true when shapes changed. */
export function look(renderer, eyes, now = performance.now()) {
  if (waiting.length) waiting.shift()();
  if (!places.size || now - last < 250) return false;
  last = now; const { pics, changed } = plan(eyes);
  if (pics.length && !busy) { const me = ++turn; busy = sharpen(pics[0], renderer).catch(() => {}).finally(() => { if (me === turn) busy = null; }); }
  return changed;
}
/** Waits until everything this camera sees is sharp: for saving pictures and videos. */
export async function ready(renderer, eye) {
  if (!places.size) return;
  hurry = true; for (const r of waiting.splice(0)) r();
  try {
    await busy;
    for (let i = 0; i < 40; i++) { last = performance.now() + 1500; const { pics } = plan([eye]); if (!pics.length || !(await sharpen(pics[0], renderer))) break; }
  } finally { hurry = false; }
}
export const eyeOf = (cam, H) => ({ p: Array.isArray(cam.p) ? new THREE.Vector3(...cam.p) : cam.p, focal: H / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)), min: 0.2 });
export const report = () => ({ places: places.size, sharp: all().filter((e) => e.now > e.low).map((e) => [e.now, +e.d.toFixed(2)]), pics: all().length, texMB: Math.round(all().reduce((a, e) => a + e.bytes(e.now), 0) / 1e6), tris: [...places].flatMap((p) => p.shapes).reduce((a, g) => a + (g.isFull ? g.full : g.low) * g.n, 0), full: [...places].flatMap((p) => p.shapes).filter((g) => g.isFull).length, shapes: [...places].flatMap((p) => p.shapes).length });
