// heemb4by VR – makes big models light enough for a headset.
// The files themselves are never changed: only what goes into the graphics memory gets smaller,
// so the same project opened on a strong computer still shows more detail.
import * as THREE from 'three';
import { addPlace, setRoom, packed } from './near.js';

const MB = 1048576;
export const SMALL_DEVICE = /OculusBrowser|Quest|Pico|Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
/** What all models together may use. level 1: the last try crashed, so go much lower. */
export function room(level = 0) {
  const r = SMALL_DEVICE ? { tex: 256 * MB, tris: 600e3, side: 2048 } : { tex: 1024 * MB, tris: 4e6, side: 4096 };
  return level ? { tex: r.tex / 4, tris: r.tris / 4, side: r.side / 4, shape: 60 * MB } : { ...r, shape: (SMALL_DEVICE ? 240 : 700) * MB };
}
const MAPS = ['map', 'emissiveMap', 'alphaMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'bumpMap', 'displacementMap', 'lightMap', 'specularMap', 'specularColorMap', 'specularIntensityMap', 'clearcoatMap', 'clearcoatNormalMap', 'clearcoatRoughnessMap', 'sheenColorMap', 'sheenRoughnessMap', 'transmissionMap', 'thicknessMap', 'iridescenceMap', 'iridescenceThicknessMap', 'anisotropyMap'];
const COLOR = new Set(['map', 'emissiveMap', 'alphaMap']);
const breathe = () => new Promise((r) => setTimeout(r, 0)); // lets the headset draw in between
const matsOf = (o) => (Array.isArray(o.material) ? o.material : o.material ? [o.material] : []);
const corners = (g) => (g.index ? g.index.count : g.attributes.position?.count || 0);

/** What gets drawn while everything is light. */
function shapesTris(now, object) { let n = 0; object.traverse((o) => { if (o.isMesh && o.geometry?.attributes.position) n += Math.min(corners(o.geometry), o.geometry.drawRange.count) / 3 * (o.isInstancedMesh ? o.count : 1); }); return n; }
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

/** The light version of every picture, with the way back to the full one. */
async function lightPictures(tex, budget, max, place, pictures, tell) {
  for (const [t, color] of tex) if (!t.isVideoTexture && t.image) { const e = pictures.get(t.source) || { list: [], color: false, areas: [], slots: [], place }; e.list.push(t); e.color ||= color; pictures.set(t.source, e); }
  const list = [...pictures.values()], cost = (s) => list.reduce((a, e) => a + bytesAt(e.list[0], e.color ? s : s / 2), 0);
  let side = max.side / 2; while (side > 128 && cost(side) > budget) side /= 2;
  let i = 0, sum = 0;
  for (const e of list) {
    const t = e.list[0], [w, h] = sizeOf(t), top = Math.max(w, h), low = e.color ? side : side / 2; i++;
    e.w = w; e.h = h; e.full = e.low = e.now = top;
    if (t.isCompressedTexture) { const m = t.mipmaps; e.mips = m; e.bytes = (s) => { let k = 0; while (k < m.length - 1 && Math.max(m[k].width, m[k].height) > s) k++; return m.slice(k).reduce((a, x) => a + (x.data?.byteLength || 0), 0); }; }
    else e.bytes = (s) => { const k = Math.min(1, s / top); return w * h * k * k * 5.36; };
    if (e.color) for (const x of e.list) if (x.anisotropy === 1) x.anisotropy = 4; // walls you look along stay readable
    if (top > low && !t.image.data) {
      e.full = top; while (e.full > (e.color ? max.side * 2 : max.side)) e.full /= 2; while (e.low / 2 >= low) e.low /= 2; if (e.low > low) e.low = low; e.now = e.low;
      if (e.mips) { let k = 0; while (k < e.mips.length - 1 && Math.max(e.mips[k].width, e.mips[k].height) > e.low) k++; for (const x of e.list) { x.mipmaps = e.mips.slice(k); x.image = { ...x.image, width: x.mipmaps[0].width, height: x.mipmaps[0].height }; x.needsUpdate = true; } } else {
        const was = t.image, k = e.low / top, c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
        const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(was, 0, 0, c.width, c.height);
        e.small = c; e.file = packed(was) || was; t.source.data = c; for (const y of e.list) y.needsUpdate = true;
        if (e.file !== was && was.tagName === 'IMG') was.removeAttribute('src');
      }
    }
    sum += e.bytes(e.now); if (i % 4 === 0) { tell(i / list.length * 0.4); await breathe(); }
  }
  return sum;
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

/* ---------- big places: a light version of everything, and the full one for what's near (near.js) */
const kindOf = (g) => Object.keys(g.attributes).sort().map((k) => k + g.attributes[k].itemSize).join();
const indexOf = (g) => { const n = corners(g), o = new Uint32Array(n); for (let i = 0; i < n; i++) o[i] = g.index ? g.index.getX(i) : i; return o; };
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

/** The boxes that hold these triangles. Something wide is cut in blocks, so "near" means near to a wall and not to the whole city. */
function boxesOf(pos, idx, block) {
  const cells = new Map(), v = new THREE.Vector3();
  for (let i = 0; i + 2 < idx.length; i += 3) {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let k = 0; k < 3; k++) { v.fromBufferAttribute(pos, idx[i + k]); x0 = Math.min(x0, v.x); y0 = Math.min(y0, v.y); z0 = Math.min(z0, v.z); x1 = Math.max(x1, v.x); y1 = Math.max(y1, v.y); z1 = Math.max(z1, v.z); }
    const key = Math.floor((x0 + x1) / 2 / block) * 73856093 ^ Math.floor((y0 + y1) / 2 / block) * 19349663 ^ Math.floor((z0 + z1) / 2 / block) * 83492791;
    const c = cells.get(key); if (!c) cells.set(key, [x0, y0, z0, x1, y1, z1]);
    else { if (x0 < c[0]) c[0] = x0; if (y0 < c[1]) c[1] = y0; if (z0 < c[2]) c[2] = z0; if (x1 > c[3]) c[3] = x1; if (y1 > c[4]) c[4] = y1; if (z1 > c[5]) c[5] = z1; }
  }
  return [...cells.values()];
}
const moved = (b, m) => { const x = new THREE.Box3(new THREE.Vector3(b[0], b[1], b[2]), new THREE.Vector3(b[3], b[4], b[5])).applyMatrix4(m); return [x.min.x, x.min.y, x.min.z, x.max.x, x.max.y, x.max.z]; };
/** How much of a picture goes on one unit of surface. */
function density(g, idx) {
  const p = g.attributes.position, u = g.attributes.uv; if (!u) return 0;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(); let A = 0, U = 0; const step = Math.max(1, Math.floor(idx.length / 3 / 400)) * 3;
  for (let i = 0; i + 2 < idx.length; i += step) {
    a.fromBufferAttribute(p, idx[i]); b.fromBufferAttribute(p, idx[i + 1]).sub(a); c.fromBufferAttribute(p, idx[i + 2]).sub(a); A += b.cross(c).length();
    const x = u.getX(idx[i]), y = u.getY(idx[i]); U += Math.abs((u.getX(idx[i + 1]) - x) * (u.getY(idx[i + 2]) - y) - (u.getX(idx[i + 2]) - x) * (u.getY(idx[i + 1]) - y));
  }
  return A > 0 && U > 0 ? Math.sqrt(U / A) : 0;
}
/** The same corners with fewer triangles. locked: the edge has to keep fitting the block next to it. */
function lowIndex(g, idx, S, ratio, error, locked) {
  const names = Object.keys(g.attributes), attrs = {}; for (const k of names) attrs[k] = plain(g.attributes[k]);
  const map = g.userData.weld ||= weld(attrs, attrs.position.count), w = new Uint32Array(idx.length); for (let i = 0; i < idx.length; i++) w[i] = map[idx[i]];
  const [out] = S.simplify(w, attrs.position.array, 3, Math.max(36, Math.floor(idx.length / 3 * ratio) * 3), error, locked ? ['LockBorder'] : []);
  return out.length && out.length < idx.length * 0.9 ? out : null;
}
const setScale = (o) => { const x = new THREE.Matrix4(); let s = 0; for (let i = 0; i < Math.min(o.count, 20); i++) { o.getMatrixAt(i, x); s = Math.max(s, x.getMaxScaleOnAxis()); } return s || 1; };
async function bigPlace(object, info, max, pictures, tell) {
  object.updateMatrixWorld(true);
  const back = object.matrixWorld.clone().invert(), box = new THREE.Box3(), pieces = [], S = await simplifier();
  object.traverse((o) => {
    if (!o.isMesh || !o.geometry.attributes.position || !corners(o.geometry)) return;
    const g = o.geometry, m = back.clone().multiply(o.matrixWorld); if (!g.boundingBox) g.computeBoundingBox();
    const set = o.isInstancedMesh && !o.instanceColor && !o.morphTexture && !Object.values(g.attributes).some((a) => a.isInstancedBufferAttribute);
    const b = g.boundingBox.clone().applyMatrix4(m); if (o.isInstancedMesh) { o.computeBoundingBox(); b.copy(o.boundingBox).applyMatrix4(m); } box.union(b);
    let vis = true; for (let p = o; p && p !== object; p = p.parent) vis &&= p.visible;
    pieces.push({ o, g, m, b, set, simple: vis && (set || !o.isInstancedMesh) && !o.isBatchedMesh && !o.isSkinnedMesh && !o.children.length && !Array.isArray(o.material) && !Object.keys(g.morphAttributes).length && !g.drawRange.start && g.drawRange.count === Infinity });
  });
  const size = box.getSize(new THREE.Vector3()), wide = Math.max(size.x, size.y, size.z) || 1, cell = wide / 7, block = wide / 40;
  const ratio = Math.min(0.5, Math.max(0.02, max.tris * 0.45 / info.tris)), few = info.tris <= max.tris;
  // 1. the light version of every shape, once per shape
  const made = new Map(); let done = 0;
  for (const p of pieces) {
    if (!p.simple || made.has(p.g)) continue;
    const idx = indexOf(p.g), s = p.g.boundingBox.getSize(new THREE.Vector3()), scale = p.m.getMaxScaleOnAxis(), own = Math.max(s.x, s.y, s.z), chunks = [];
    if (!p.set && own * scale > cell * 1.5 && idx.length > 30000) { // one shape across half the city: cut in blocks that share their corners
      const by = new Map(), P = p.g.attributes.position, c = cell / scale, o = p.g.boundingBox.min;
      for (let i = 0; i < idx.length; i += 3) { const k = [P.getX(idx[i]) - o.x, P.getY(idx[i]) - o.y, P.getZ(idx[i]) - o.z].map((x) => Math.floor(x / c)).join(); (by.get(k) || by.set(k, []).get(k)).push(idx[i], idx[i + 1], idx[i + 2]); }
      for (const l of by.values()) chunks.push({ full: Uint32Array.from(l), cut: true });
    } else chunks.push({ full: idx, cut: false });
    for (const c of chunks) {
      c.boxes = boxesOf(p.g.attributes.position, c.full, block / scale);
      const e = c.cut ? Math.min(0.03, 0.03 * block / cell * 4) : 0.04;
      c.low = few || c.full.length < 900 ? null : lowIndex(p.g, c.full, S, ratio, e, c.cut);
    }
    delete p.g.userData.weld; made.set(p.g, { chunks, dense: density(p.g, idx) });
    if (++done % 8 === 0 || idx.length > 60000) { tell(0.4 + 0.45 * done / info.geo.size); await breathe(); }
  }
  // 2. where each picture is used
  for (const p of pieces) {
    const x = made.get(p.g), near = x ? x.chunks.flatMap((c) => c.boxes) : [[...p.g.boundingBox.min, ...p.g.boundingBox.max]], dense = (x ? x.dense : density(p.g, indexOf(p.g))) / (p.m.getMaxScaleOnAxis() * (p.set ? setScale(p.o) : 1) || 1);
    if (p.set) p.spots = Array.from({ length: p.o.count }, (_, i) => { const x = new THREE.Matrix4(); p.o.getMatrixAt(i, x); return x.premultiply(p.m); });
    const whole = [...p.g.boundingBox.min, ...p.g.boundingBox.max], boxes = p.set ? p.spots.map((s) => moved(whole, s)) : p.o.isInstancedMesh ? [[...p.b.min, ...p.b.max]] : near.map((b) => moved(b, p.m)); p.dense = dense;
    for (const mt of matsOf(p.o)) for (const k of MAPS) { const t = mt?.[k], e = t && pictures.get(t.source); if (e && !e.slots.some((s) => s.mat === mt && s.key === k)) e.slots.push({ mat: mt, key: k, soft: t }); if (e && !(e.lastPiece === p && e.lastMap === t)) { e.lastPiece = p; e.lastMap = t; const r = Math.max(Math.abs(t.repeat.x), Math.abs(t.repeat.y)) || 1; const d = Math.max(1e-6, dense * r); const same = e.areas.find((a) => Math.abs(a.dense / d - 1) < 0.15); if (same) for (const b of boxes) same.boxes.push(...b); else e.areas.push({ dense: d, boxes: boxes.flat() }); } }
  }
  for (const e of pictures.values()) { delete e.lastPiece; delete e.lastMap; }
  // 3. the same piece in many places, and different pieces with the same look in the same block, are drawn in one go
  const shapes = [], join = pieces.filter((p) => p.simple).length >= 150, V = new THREE.Vector3();
  const add = (g, from, chunk, boxes, times) => {
    const full = chunk.full.length / 3, low = chunk.low ? chunk.low.length / 3 : full, n = g.attributes.position.count, A = n < 65535 ? Uint16Array : Uint32Array;
    const idx = new A(chunk.full.length + (chunk.low?.length || 0)); idx.set(chunk.full); if (chunk.low) idx.set(chunk.low, chunk.full.length);
    g.setIndex(new THREE.BufferAttribute(idx, 1)); g.setDrawRange(chunk.low ? full * 3 : 0, low * 3);
    if (chunk.low) shapes.push({ geometry: g, full, low, n: times, boxes: boxes.flat(), isFull: false });
  };
  const share = (g, boxes) => { const s = new THREE.BufferGeometry(); for (const k in g.attributes) s.setAttribute(k, g.attributes[k]); s.name = g.name; const b = (s.boundingBox = new THREE.Box3()); for (const q of boxes) { b.expandByPoint(V.set(q[0], q[1], q[2])); b.expandByPoint(V.set(q[3], q[4], q[5])); } s.boundingSphere = b.getBoundingSphere(new THREE.Sphere()); return s; };
  const like = (mesh, from) => { mesh.name = from.name; mesh.castShadow = from.castShadow; mesh.receiveShadow = from.receiveShadow; mesh.renderOrder = from.renderOrder; object.add(mesh); return mesh; };
  const cellOf = (b) => ['x', 'y', 'z'].map((k) => Math.floor(((b.min[k] + b.max[k]) / 2 - box.min[k]) / cell)).join();
  const same = new Map(), left = [];
  for (const p of pieces) {
    if (!p.simple) continue;
    const { chunks } = made.get(p.g);
    if (p.set) { // already many of the same: one set per block, so the ones near you can be complete
      const by = new Map(), whole = [...p.g.boundingBox.min, ...p.g.boundingBox.max];
      for (const s of p.spots) { const b = moved(whole, s), k = [0, 1, 2].map((q) => Math.floor(((b[q] + b[q + 3]) / 2 - box.min.getComponent(q)) / cell)).join(); (by.get(k) || by.set(k, []).get(k)).push([s, b]); }
      for (const l of by.values()) { const g = share(p.g, chunks[0].boxes), im = new THREE.InstancedMesh(g, p.o.material, l.length); l.forEach(([s], i) => im.setMatrixAt(i, s)); add(g, p.o, chunks[0], l.map(([, b]) => b), l.length); like(im, p.o); }
      p.o.removeFromParent(); continue;
    }
    if (chunks.length > 1) { // cut in blocks
      for (const c of chunks) { const g = share(p.g, c.boxes), mesh = new THREE.Mesh(g, p.o.material); add(g, p.o, c, c.boxes.map((b) => moved(b, p.m)), 1); like(mesh, p.o); mesh.matrix.copy(p.m); mesh.matrixAutoUpdate = false; }
      p.o.removeFromParent(); continue;
    }
    p.flip = p.m.determinant() < 0; p.cell = cellOf(p.b);
    const k = [p.g.uuid, p.o.material.uuid, p.cell].join(); if (join && !p.flip && !p.o.material.transparent && chunks[0].full.length >= 900) (same.get(k) || same.set(k, []).get(k)).push(p); else left.push(p);
  }
  for (const list of same.values()) {
    if (list.length < 4) { left.push(...list); continue; }
    const c = made.get(list[0].g).chunks[0], g = share(list[0].g, c.boxes), im = new THREE.InstancedMesh(g, list[0].o.material, list.length);
    list.forEach((p, i) => { im.setMatrixAt(i, p.m); p.o.removeFromParent(); }); add(g, list[0].o, c, list.map((p) => [...p.b.min, ...p.b.max]), list.length); like(im, list[0].o);
  }
  const groups = new Map();
  for (const p of left) { const k = join && !p.o.material.transparent ? [p.o.material.uuid, kindOf(p.g), p.cell, p.o.castShadow].join('|') : p.o.uuid; (groups.get(k) || groups.set(k, []).get(k)).push(p); }
  for (const list of groups.values()) {
    if (list.length < 2) { const p = list[0], c = made.get(p.g).chunks[0]; if (c.low) { const g = share(p.g, c.boxes); add(g, p.o, c, [[...p.b.min, ...p.b.max]], 1); p.o.geometry = g; } continue; }
    const at = list.map((p) => made.get(p.g).chunks[0]), verts = list.reduce((a, p) => a + p.g.attributes.position.count, 0), any = at.some((c) => c.low);
    const full = new Uint32Array(at.reduce((a, c) => a + c.full.length, 0)), low = any ? new Uint32Array(at.reduce((a, c) => a + (c.low || c.full).length, 0)) : null, g = new THREE.BufferGeometry(), out = {};
    for (const [k, a] of Object.entries(list[0].g.attributes)) out[k] = new THREE.BufferAttribute(new Float32Array(verts * a.itemSize), a.itemSize);
    let v = 0, i = 0, j = 0; const nm = new THREE.Matrix3();
    const copy = (from, to, n, flip) => { for (let q = 0; q < from.length; q += 3) { to[n++] = from[q] + v; to[n++] = from[flip ? q + 2 : q + 1] + v; to[n++] = from[flip ? q + 1 : q + 2] + v; } return n; };
    list.forEach((p, x) => {
      nm.getNormalMatrix(p.m);
      for (const [k, a] of Object.entries(p.g.attributes)) {
        const s = plain(a), o = out[k].array, z = s.itemSize; o.set(s.array.subarray(0, s.count * z), v * z);
        if (k === 'position' || k === 'normal' || k === 'tangent') for (let q = 0; q < s.count; q++) { const w = (v + q) * z; V.fromArray(o, w); if (k === 'position') V.applyMatrix4(p.m); else if (k === 'normal') V.applyMatrix3(nm).normalize(); else V.transformDirection(p.m); V.toArray(o, w); }
      }
      i = copy(at[x].full, full, i, p.flip); if (low) j = copy(at[x].low || at[x].full, low, j, p.flip);
      v += p.g.attributes.position.count; p.o.removeFromParent();
    });
    for (const k in out) g.setAttribute(k, out[k]);
    add(g, list[0].o, { full, low }, list.map((p) => [...p.b.min, ...p.b.max]), 1); like(new THREE.Mesh(g, list[0].o.material), list[0].o);
  }
  return shapes;
}

/**
 * Fits a freshly loaded model into the room that's left. used: what the models already here take.
 * still: nothing in it moves by itself, so pieces may be joined. Returns what it takes, and what it took before.
 */
export async function lighten(object, { used = { tex: 0, tris: 0 }, level = 0, still = false, clips = [], sharp = true, tell = () => {} } = {}) {
  let before = look(object);
  // some kinds of files hand over their pictures a moment later
  for (let i = 0; i < 30 && [...before.tex.keys()].some((t) => !t.image || (t.image.tagName === 'IMG' && !t.image.complete)); i++) await new Promise((r) => setTimeout(r, 100));
  before = look(object);
  const max = room(level), startTris = before.tris, startMeshes = before.meshes;
  const texBefore = [...new Map([...before.tex.keys()].map((t) => [t.source, t])).values()].reduce((a, t) => a + bytesAt(t, 1e9), 0);
  if (SMALL_DEVICE) plainGlass(object);
  let tex, shapes = [];
  const bytes = [...before.geo.keys()].reduce((a, g) => a + Object.values(g.attributes).reduce((b, x) => b + x.count * x.itemSize * 4, 0) + corners(g) * 5, 0);
  // a place that only moves as a whole (it gets its real size from an animation, say) stands still on the inside
  let base = object;
  if (still && clips.length) {
    const names = new Set(clips.flatMap((c) => c.tracks.map((t) => THREE.PropertyBinding.parseTrackName(t.name).nodeName))), one = names.size === 1 && THREE.PropertyBinding.findNode(object, [...names][0]);
    let inside = 0, all = 0; object.traverse((o) => { if (o.isMesh) all++; }); if (one) one.traverse((o) => { if (o.isMesh && o !== one) inside++; });
    if (one && inside === all) base = one; else still = false;
  }
  const place = sharp && still && (texBefore > 32 * MB || before.tris > max.tris / 4 || before.meshes >= 150);
  if (place) {
    // a big place: light everywhere, complete where someone is
    const p = { object: base, whole: object, pics: [], shapes }, pictures = new Map();
    setRoom(max.tex * 0.75, max.tris);
    tex = await lightPictures(before.tex, Math.max(max.tex * 0.4 - used.tex, max.tex / 12), max, p, pictures, tell);
    if (bytes > max.shape) { await fewerTriangles(object, before, before.tris * max.shape / bytes, tell); before = look(object); }
    p.shapes = await bigPlace(base, before, max, pictures, tell);
    p.pics = [...pictures.values()].filter((e) => e.areas.length && e.full > e.low); addPlace(p);
  } else {
    // even a full scene leaves a new model some room
    tex = await smallerPictures(before.tex, Math.max(max.tex - used.tex, max.tex / 6), max.side, tell);
    const tris = Math.max(max.tris - used.tris, max.tris / 6);
    if (before.tris > tris) await fewerTriangles(object, before, tris * 0.9, tell);
    if (still && !clips.length && before.meshes >= 150) joinPieces(object);
  }
  tell(1);
  const now = look(object);
  return { tex, place, tris: shapesTris(now, object), meshes: now.meshes, was: { tex: texBefore, tris: startTris, meshes: startMeshes }, lighter: tex < texBefore * 0.9 || shapesTris(now, object) < startTris * 0.95 };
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
