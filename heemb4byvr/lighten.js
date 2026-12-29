// heemb4by VR – makes big models light enough for a headset.
// The files themselves are never changed: only what goes into the graphics memory gets smaller,
// so the same project opened on a strong computer still shows more detail.
import * as THREE from 'three';

const MB = 1048576;
export const SMALL_DEVICE = /OculusBrowser|Quest|Pico|Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
/** What all models together may use. level 1: the last try crashed, so go much lower. */
export function room(level = 0) {
  const r = SMALL_DEVICE ? { tex: 256 * MB, tris: 600e3, side: 2048 } : { tex: 1024 * MB, tris: 4e6, side: 4096 };
  return level ? { tex: r.tex / 4, tris: r.tris / 4, side: r.side / 4 } : r;
}
const MAPS = ['map', 'emissiveMap', 'alphaMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'bumpMap', 'displacementMap', 'lightMap', 'specularMap', 'specularColorMap', 'specularIntensityMap', 'clearcoatMap', 'clearcoatNormalMap', 'clearcoatRoughnessMap', 'sheenColorMap', 'sheenRoughnessMap', 'transmissionMap', 'thicknessMap', 'iridescenceMap', 'iridescenceThicknessMap', 'anisotropyMap'];
const COLOR = new Set(['map', 'emissiveMap', 'alphaMap']);
const breathe = () => new Promise((r) => setTimeout(r, 0)); // lets the headset draw in between
const matsOf = (o) => (Array.isArray(o.material) ? o.material : o.material ? [o.material] : []);
const corners = (g) => (g.index ? g.index.count : g.attributes.position?.count || 0);

function look(object) {
  const tex = new Map(), geo = new Map();
  let tris = 0, meshes = 0;
  object.traverse((o) => {
    if (o.isMesh && o.geometry?.attributes.position) {
      const n = o.isInstancedMesh ? o.count : 1;
      tris += corners(o.geometry) / 3 * n; meshes++;
      const e = geo.get(o.geometry) || { uses: 0, fixed: false };
      e.uses += n; if (o.isSkinnedMesh || Object.keys(o.geometry.morphAttributes).length) e.fixed = true;
      geo.set(o.geometry, e);
    }
    for (const m of matsOf(o)) for (const k of MAPS) if (m?.[k]) tex.set(m[k], tex.get(m[k]) || COLOR.has(k));
  });
  return { tex, geo, tris, meshes };
}

/* ---------- pictures */
const sizeOf = (t) => { const i = t.image; return i ? [i.naturalWidth || i.videoWidth || i.width || 0, i.naturalHeight || i.videoHeight || i.height || 0] : [0, 0]; };
function bytesAt(t, side) {
  if (t.isCompressedTexture) {
    let skip = 0; while (skip < t.mipmaps.length - 1 && Math.max(t.mipmaps[skip].width, t.mipmaps[skip].height) > side) skip++;
    return t.mipmaps.slice(skip).reduce((a, m) => a + (m.data?.byteLength || 0), 0);
  }
  const [w, h] = sizeOf(t), k = Math.min(1, side / Math.max(w, h, 1));
  return w * h * k * k * 4 * 1.34;
}
async function smallerPictures(tex, budget, most, tell) {
  // several textures often share one picture: it's stored once per source
  const seen = new Map();
  for (const [t, color] of tex) if (!t.isVideoTexture && t.image) { const e = seen.get(t.source) || { list: [], color: false }; e.list.push(t); e.color ||= color; seen.set(t.source, e); }
  const all = [...seen.values()], cost = (s) => all.reduce((a, e) => a + bytesAt(e.list[0], e.color ? s : s / 2), 0);
  let side = most; while (side > 128 && cost(side) > budget) side /= 2;
  let i = 0;
  for (const e of all) {
    const t = e.list[0], max = e.color ? side : side / 2; i++;
    if (t.isCompressedTexture) {
      let skip = 0; while (skip < t.mipmaps.length - 1 && Math.max(t.mipmaps[skip].width, t.mipmaps[skip].height) > max) skip++;
      if (skip) for (const x of e.list) { x.mipmaps = x.mipmaps.slice(skip); x.image = { ...x.image, width: x.mipmaps[0].width, height: x.mipmaps[0].height }; x.needsUpdate = true; }
      continue;
    }
    const [w, h] = sizeOf(t);
    if (!w || !h || Math.max(w, h) <= max || t.image.data) continue; // raw pixels are left alone
    const k = max / Math.max(w, h), W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k)), was = t.image;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(was, 0, 0, W, H);
    t.source.data = c; for (const y of e.list) y.needsUpdate = true;
    if (was.close) was.close(); else if (was.tagName === 'IMG') was.removeAttribute('src'); // let go of the big one
    if (i % 4 === 0) { tell(i / all.length * 0.5); await breathe(); }
  }
  return cost(side);
}

/* ---------- shapes */
let simp = null;
async function simplifier() {
  if (!simp) { simp = (await import('./libs/meshopt_simplifier.module.js')).MeshoptSimplifier; await simp.ready; simp.useExperimentalFeatures = true; }
  return simp;
}
/** Plain copies of a geometry's numbers, whatever way the file packed them. */
function plain(a) {
  if (!a.isInterleavedBufferAttribute && !a.normalized && a.array instanceof Float32Array) return a;
  const n = a.itemSize, out = new Float32Array(a.count * n);
  const get = [a.getX, a.getY, a.getZ, a.getW];
  for (let i = 0; i < a.count; i++) for (let k = 0; k < n; k++) out[i * n + k] = get[k].call(a, i);
  return new THREE.BufferAttribute(out, n);
}
/** Joins corners that are exactly the same, so neighbors know each other. */
function weld(attrs, count) {
  const names = Object.keys(attrs), map = new Uint32Array(count);
  const words = names.map((k) => new Uint32Array(attrs[k].array.buffer, attrs[k].array.byteOffset, attrs[k].array.length)), sizes = names.map((k) => attrs[k].itemSize);
  const size = 2 ** Math.ceil(Math.log2(count * 1.5 + 1)), table = new Int32Array(size).fill(-1);
  for (let i = 0; i < count; i++) {
    let h = 17;
    for (let a = 0; a < words.length; a++) for (let k = 0; k < sizes[a]; k++) h = Math.imul(h ^ words[a][i * sizes[a] + k], 0x5bd1e995) ^ (h >>> 13);
    let s = (h >>> 0) & (size - 1);
    for (;;) {
      const j = table[s];
      if (j < 0) { table[s] = i; map[i] = i; break; }
      let same = true;
      for (let a = 0; same && a < words.length; a++) for (let k = 0; k < sizes[a]; k++) if (words[a][i * sizes[a] + k] !== words[a][j * sizes[a] + k]) { same = false; break; }
      if (same) { map[i] = j; break; }
      s = (s + 1) & (size - 1);
    }
  }
  return map;
}
/** Fewer triangles in the same shape. Returns null when it can't be made simpler. */
function simpler(g, S, ratio, error) {
  if (g.groups.length > 1) return null; // several materials in one mesh
  const attrs = {}; for (const [k, a] of Object.entries(g.attributes)) attrs[k] = plain(a);
  const count = attrs.position.count, map = weld(attrs, count), n = corners(g), idx = new Uint32Array(n);
  for (let i = 0; i < n; i++) idx[i] = map[g.index ? g.index.getX(i) : i];
  const want = Math.max(36, Math.floor(n / 3 * ratio) * 3);
  const [out] = S.simplify(idx, attrs.position.array, 3, Math.min(want, n), error);
  if (!out.length || out.length > n * 0.95) return null;
  const [remap, used] = S.compactMesh(out); // out is renumbered in place
  const ng = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(attrs)) {
    const s = a.itemSize, arr = new Float32Array(used * s);
    for (let i = 0; i < count; i++) if (remap[i] !== 0xffffffff) for (let c = 0; c < s; c++) arr[remap[i] * s + c] = a.array[i * s + c];
    ng.setAttribute(k, new THREE.BufferAttribute(arr, s));
  }
  ng.setIndex(new THREE.BufferAttribute(used < 65535 ? new Uint16Array(out) : out, 1));
  ng.name = g.name;
  return ng;
}
async function fewerTriangles(object, info, budget, tell) {
  const S = await simplifier(), swap = new Map(), work = [...info.geo].filter(([g, e]) => !e.fixed && corners(g) > 600);
  const big = work.reduce((a, [g, e]) => a + corners(g) / 3 * e.uses, 0), rest = info.tris - big;
  const ratio = Math.max(0.03, (budget - rest) / big);
  let i = 0;
  for (const [g] of work) {
    const ng = simpler(g, S, ratio, ratio < 0.25 ? 0.05 : 0.02);
    if (ng) swap.set(g, ng);
    if (++i % 6 === 0 || corners(g) > 60000) { tell(0.5 + i / work.length * 0.4); await breathe(); }
  }
  object.traverse((o) => { if (swap.has(o.geometry)) o.geometry = swap.get(o.geometry); });
  for (const g of swap.keys()) g.dispose();
}

/** Glass that bends light makes the headset draw the whole world twice. Plain see-through glass doesn't. */
function plainGlass(object) {
  object.traverse((o) => {
    for (const m of matsOf(o)) if (m?.isMeshPhysicalMaterial) {
      if (m.transmission > 0) { m.opacity = Math.min(m.opacity, 1 - 0.7 * m.transmission); m.transparent = true; m.depthWrite = false; m.transmission = 0; m.transmissionMap = null; }
      m.clearcoat = 0; m.sheen = 0; m.iridescence = 0; m.anisotropy = 0;
    }
  });
}

/* ---------- fewer separate pieces */
const kindOf = (g) => Object.keys(g.attributes).sort().map((k) => k + g.attributes[k].itemSize).join();
/** Joins hundreds of still pieces that share a material: the headset draws them in far fewer goes. */
function joinPieces(object) {
  object.updateMatrixWorld(true);
  const inv = object.matrixWorld.clone().invert(), box = new THREE.Box3(), pieces = [];
  object.traverse((o) => {
    if (!o.isMesh || o.isSkinnedMesh || o.isInstancedMesh || o.isBatchedMesh || o.children.length || Array.isArray(o.material) || !o.material || !o.visible) return;
    const g = o.geometry; if (!g.attributes.position || Object.keys(g.morphAttributes).length || g.drawRange.start || g.drawRange.count !== Infinity) return;
    for (let p = o.parent; p && p !== object; p = p.parent) if (!p.visible) return;
    const m = inv.clone().multiply(o.matrixWorld);
    if (!g.boundingBox) g.computeBoundingBox();
    const b = g.boundingBox.clone().applyMatrix4(m); box.union(b);
    pieces.push({ o, g, m, flip: m.determinant() < 0, at: b.getCenter(new THREE.Vector3()) });
  });
  if (pieces.length < 150) return;
  const size = box.getSize(new THREE.Vector3()), cell = Math.max(size.x, size.y, size.z) / 4 || 1;
  const drop = (list) => { for (const p of list) p.o.removeFromParent(); };
  const add = (mesh, from) => { mesh.name = from.name; mesh.castShadow = from.castShadow; mesh.receiveShadow = from.receiveShadow; mesh.renderOrder = from.renderOrder; object.add(mesh); };
  // the same shape many times over: one shape, many places
  const same = new Map(), left = [];
  for (const p of pieces) { if (p.flip) { left.push(p); continue; } const k = p.g.uuid + p.o.material.uuid; (same.get(k) || same.set(k, []).get(k)).push(p); }
  for (const list of same.values()) {
    if (list.length < 4 || corners(list[0].g) < 300) { left.push(...list); continue; }
    const im = new THREE.InstancedMesh(list[0].g, list[0].o.material, list.length);
    list.forEach((p, i) => im.setMatrixAt(i, p.m)); drop(list); add(im, list[0].o);
  }
  // different shapes, same material, same corner of the world: one shape
  const groups = new Map();
  for (const p of left) {
    if (p.o.material.transparent) continue; // see-through things have to stay sortable
    const c = p.at.clone().sub(box.min).divideScalar(cell).floor(), k = [p.o.material.uuid, kindOf(p.g), c.x, c.y, c.z, p.o.castShadow].join('|');
    (groups.get(k) || groups.set(k, []).get(k)).push(p);
  }
  const gone = new Set();
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const verts = list.reduce((a, p) => a + p.g.attributes.position.count, 0), n = list.reduce((a, p) => a + corners(p.g), 0);
    const g = new THREE.BufferGeometry(), idx = verts < 65535 ? new Uint16Array(n) : new Uint32Array(n), out = {};
    for (const [k, a] of Object.entries(list[0].g.attributes)) out[k] = new THREE.BufferAttribute(new Float32Array(verts * a.itemSize), a.itemSize);
    let v = 0, i = 0; const t = new THREE.Vector3(), nm = new THREE.Matrix3();
    for (const p of list) {
      nm.getNormalMatrix(p.m);
      for (const [k, a] of Object.entries(p.g.attributes)) {
        const s = plain(a), o = out[k].array, z = s.itemSize; o.set(s.array.subarray(0, s.count * z), v * z);
        if (k === 'position' || k === 'normal' || k === 'tangent') for (let q = 0; q < s.count; q++) { const w = (v + q) * z; t.fromArray(o, w); if (k === 'position') t.applyMatrix4(p.m); else if (k === 'normal') t.applyMatrix3(nm).normalize(); else t.transformDirection(p.m); t.toArray(o, w); }
      }
      const c = corners(p.g), get = (q) => (p.g.index ? p.g.index.getX(q) : q) + v;
      for (let q = 0; q < c; q += 3) { idx[i++] = get(q); idx[i++] = get(p.flip ? q + 2 : q + 1); idx[i++] = get(p.flip ? q + 1 : q + 2); }
      v += p.g.attributes.position.count; gone.add(p.g);
    }
    for (const k in out) g.setAttribute(k, out[k]);
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    drop(list); add(new THREE.Mesh(g, list[0].o.material), list[0].o);
  }
  object.traverse((o) => gone.delete(o.geometry)); for (const g of gone) g.dispose();
}

/**
 * Fits a freshly loaded model into the room that's left. used: what the models already here take.
 * still: nothing in it moves by itself, so pieces may be joined. Returns what it takes, and what it took before.
 */
export async function lighten(object, { used = { tex: 0, tris: 0 }, level = 0, still = false, tell = () => {} } = {}) {
  let before = look(object);
  // some kinds of files hand over their pictures a moment later
  for (let i = 0; i < 30 && [...before.tex.keys()].some((t) => !t.image || (t.image.tagName === 'IMG' && !t.image.complete)); i++) await new Promise((r) => setTimeout(r, 100));
  before = look(object);
  const max = room(level);
  const texBefore = [...new Map([...before.tex.keys()].map((t) => [t.source, t])).values()].reduce((a, t) => a + bytesAt(t, 1e9), 0);
  if (SMALL_DEVICE) plainGlass(object);
  // even a full scene leaves a new model some room
  const tex = await smallerPictures(before.tex, Math.max(max.tex - used.tex, max.tex / 6), max.side, tell);
  const tris = Math.max(max.tris - used.tris, max.tris / 6);
  if (before.tris > tris) await fewerTriangles(object, before, tris * 0.9, tell);
  if (still && before.meshes >= 150) joinPieces(object);
  tell(1);
  const now = look(object);
  return { tex, tris: now.tris, meshes: now.meshes, was: { tex: texBefore, tris: before.tris, meshes: before.meshes }, lighter: tex < texBefore * 0.9 || now.tris < before.tris * 0.95 };
}

/* ---------- not crashing twice on the same thing
   While something loads there's a note on the device. If the note is still there next time, the app went down
   while loading: then everything comes in much lighter, and after a second time the project isn't opened by itself. */
const KEY = 'heemb4byvr.loading', LEVELS = 'heemb4byvr.light';
const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const write = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* no storage: no guard */ } };
let timer = 0;
export const guard = {
  /** Call once at the start. Counts a crash if the last load never finished. */
  start() { const id = read(KEY); write(KEY, null); if (!id) return null; const l = read(LEVELS) || {}; l[id] = Math.min(2, (l[id] || 0) + 1); write(LEVELS, l); return id; },
  level: (id) => (read(LEVELS) || {})[id] || 0,
  /** After it stopped opening by itself, opening it by hand is a new try. */
  retry(id) { const l = read(LEVELS) || {}; if (l[id] > 1) { l[id] = 1; write(LEVELS, l); } },
  begin(id) { clearTimeout(timer); write(KEY, id || 'new'); },
  /** The first seconds of drawing it count too. */
  end() { clearTimeout(timer); timer = setTimeout(() => write(KEY, null), 8000); },
};
addEventListener('pagehide', () => write(KEY, null));
