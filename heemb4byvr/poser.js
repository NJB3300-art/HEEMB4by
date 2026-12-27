// heemb4by posing – find the bones inside an imported character, grab them, and remember poses.
// A pose is a plain list, one entry per bone: [turn x, y, z, w, place x, y, z].
import * as THREE from 'three';

const V = () => new THREE.Vector3(), Q = () => new THREE.Quaternion();
export const SKIP = /twist|roll|nub|helper|pole|_ik|ik_|ctrl|(^|[_:.-])end$|_end|headtop/i;
export const SMALL = /thumb|index|middle|ring|pinky|little|finger|toe|eye|jaw|tongue|lip|brow|lid|cheek|hair|(?<!for)ear/i; // (a forearm is not an ear)

/** Lists the bones of a model, or null if it has none. */
export function findBones(object) {
  const bones = [];
  object.traverse((o) => { if (o.isBone && !bones.includes(o)) bones.push(o); });
  if (bones.length < 2) return null;
  const at = new Map(bones.map((b, i) => [b, i]));
  const rig = bones.map((bone) => {
    let p = bone.parent;
    while (p && !at.has(p)) p = p.parent;
    return { bone, up: p ? at.get(p) : -1, kids: [], name: bone.name || 'bone' };
  });
  rig.forEach((r, i) => { if (r.up >= 0) rig[r.up].kids.push(i); });
  // the hips: the first bone that branches. Anything above it is just the file's own plumbing.
  let hips = rig.findIndex((r) => r.up < 0);
  while (rig[hips].kids.length === 1 && rig[rig[hips].kids[0]].kids.length) hips = rig[hips].kids[0];
  if (rig[hips].kids.length < 2) hips = rig.findIndex((r) => r.up < 0);
  const above = new Set(); for (let i = rig[hips].up; i >= 0; i = rig[i].up) above.add(i);
  rig.forEach((r, i) => { r.hidden = above.has(i) || SKIP.test(r.name); r.small = SMALL.test(r.name); });
  rig.hips = hips;
  return rig;
}
const r5 = (n) => Math.round(n * 1e5) / 1e5;
export const readPose = (rig) => rig.map(({ bone: { quaternion: q, position: p } }) => [r5(q.x), r5(q.y), r5(q.z), r5(q.w), r5(p.x), r5(p.y), r5(p.z)]);
export function writePose(rig, pose) {
  rig.forEach(({ bone }, i) => { const v = pose[i]; if (!v) return; bone.quaternion.set(v[0], v[1], v[2], v[3]).normalize(); bone.position.set(v[4], v[5], v[6]); });
}
/** A pose part of the way from a to b. */
export function mixPose(a, b, t) {
  return a.map((v, i) => {
    const w = b[i]; if (!w) return v;
    const q = Q().fromArray(v).slerp(Q().fromArray(w), t);
    return [r5(q.x), r5(q.y), r5(q.z), r5(q.w), ...[4, 5, 6].map((k) => r5(v[k] + (w[k] - v[k]) * t))];
  });
}
/** Skinned characters remember where they used to be; this makes pointing at them work after posing. */
export function refreshSkin(object) { object.traverse((o) => { if (o.isSkinnedMesh) { o.boundingSphere = null; o.boundingBox = null; } }); }

const posOf = (b) => V().setFromMatrixPosition(b.matrixWorld);
const turnOf = (b) => { const q = Q(); b.matrixWorld.decompose(V(), q, V()); return q; };
function setTurn(b, q) { // turn a bone to a direction in the world
  b.parent.updateWorldMatrix(true, false);
  b.quaternion.copy(turnOf(b.parent).invert().multiply(q)).normalize();
  b.updateMatrixWorld(true);
}
const swing = (b, from, to) => setTurn(b, Q().setFromUnitVectors(from.clone().normalize(), to.clone().normalize()).multiply(turnOf(b)));

/** Which bones bend when this one is pulled, nearest first. */
function limbOf(rig, i) {
  const out = [], max = /toe|ball/i.test(rig[i].name) ? 1 : 2;
  for (let u = rig[i].up; u >= 0 && out.length < max; u = rig[u].up) {
    if (u === rig.hips || /shoulder|clavicle|collar/i.test(rig[u].name)) break;
    if (SKIP.test(rig[u].name)) continue;
    if (rig[u].kids.filter((k) => !rig[k].hidden).length > 1 && out.length) break; // the chest, or a hand with fingers
    out.push(u);
  }
  if (!out.length && rig[i].up >= 0 && rig[i].up !== rig.hips) out.push(rig[i].up); // a shoulder, or the base of the neck
  return out;
}
/** Which way the character faces, from its own left and right. */
export function facing(rig, root) {
  const side = (re) => rig.find((r) => re.test(r.name) && /leg|thigh|arm|hand|foot/i.test(r.name));
  const l = side(/left|(^|[_:.\s-])l([_.\s-]|$)/i), r = side(/right|(^|[_:.\s-])r([_.\s-]|$)/i);
  if (l && r) { const x = posOf(l.bone).sub(posOf(r.bone)).setY(0); if (x.length() > 1e-4) return x.normalize().cross(new THREE.Vector3(0, 1, 0)); }
  return new THREE.Vector3(0, 0, 1).applyQuaternion(turnOf(root)).setY(0).normalize();
}

/**
 * Takes hold of bone i. how: 'pull' (the limb follows), 'turn' (spins in place), 'move' (slides).
 * hand: the controller's world matrix. Call the returned function with the hand's matrix as it moves.
 */
export function holdBone(rig, i, how, hand, root) {
  root.updateMatrixWorld(true);
  const b = rig[i].bone, limb = limbOf(rig, i);
  const touched = [b, ...limb.map((k) => rig[k].bone)], was = touched.map((x) => [x.quaternion.clone(), x.position.clone()]);
  const rel = hand.clone().invert().multiply(b.matrixWorld), startTurn = turnOf(b), hq = Q(); hand.decompose(V(), hq, V());
  if (how === 'pull' && i !== rig.hips && !limb.length) how = 'turn'; // the top of a leg can't be pulled off the hips
  const flat = /foot|ankle/i.test(rig[i].name);  // feet stay level while the leg bends
  let bend = null;
  if (limb.length === 2) {
    const A = posOf(rig[limb[1]].bone), B = posOf(rig[limb[0]].bone), C = posOf(b), line = C.clone().sub(A).normalize();
    const off = B.clone().sub(A); off.addScaledVector(line, -off.dot(line));
    // a straight limb needs telling which way to bend: knees forwards, elbows backwards
    if (off.length() < 0.06 * A.distanceTo(B)) { off.copy(facing(rig, root)); if (!/leg|foot|ankle|calf|shin|thigh/i.test(rig[i].name + rig[limb[0]].name)) off.negate(); off.addScaledVector(line, -off.dot(line)); }
    bend = { dir: off.normalize(), line };
  }
  const nowQ = Q(), nowP = V(), to = new THREE.Matrix4();
  return function move(handNow, reach = 0) {
    if (reach) rel.premultiply(new THREE.Matrix4().makeTranslation(0, 0, reach));
    touched.forEach((x, k) => { x.quaternion.copy(was[k][0]); x.position.copy(was[k][1]); });
    touched[touched.length - 1].updateWorldMatrix(true, true);
    to.multiplyMatrices(handNow, rel); nowP.setFromMatrixPosition(to);
    handNow.decompose(V(), nowQ, V());
    const spin = nowQ.clone().multiply(hq.clone().invert()); // how the hand has turned since it took hold
    if (how === 'turn') { setTurn(b, spin.multiply(startTurn)); return; }
    if (how === 'move' || i === rig.hips) {
      b.parent.updateWorldMatrix(true, false);
      b.position.copy(b.parent.worldToLocal(nowP.clone())); b.updateMatrixWorld(true);
    } else if (limb.length === 1) {
      const a = rig[limb[0]].bone, A = posOf(a);
      if (nowP.distanceTo(A) > 1e-5) swing(a, posOf(b).sub(A), nowP.clone().sub(A));
    } else {
      const up = rig[limb[1]].bone, mid = rig[limb[0]].bone, A = posOf(up), B = posOf(mid), C = posOf(b);
      const a = A.distanceTo(B), c = B.distanceTo(C), dir = nowP.clone().sub(A);
      const d = THREE.MathUtils.clamp(dir.length(), Math.abs(a - c) + 0.02 * a, (a + c) * 0.9995);
      if (dir.lengthSq() < 1e-10) return;
      dir.normalize();
      const side = bend.dir.clone().applyQuaternion(Q().setFromUnitVectors(bend.line, dir));
      side.addScaledVector(dir, -side.dot(dir)).normalize();
      const x = (a * a - c * c + d * d) / (2 * d), h = Math.sqrt(Math.max(0, a * a - x * x));
      const B2 = A.clone().addScaledVector(dir, x).addScaledVector(side, h), C2 = A.clone().addScaledVector(dir, d);
      swing(up, B.sub(A), B2.clone().sub(A));
      const Bn = posOf(mid);
      swing(mid, posOf(b).sub(Bn), C2.sub(Bn));
    }
    // twisting your wrist twists the bone
    const ax = new THREE.Vector3(0, 0, -1).applyQuaternion(nowQ), t = 2 * Math.atan2(spin.x * ax.x + spin.y * ax.y + spin.z * ax.z, spin.w);
    setTurn(b, Q().setFromAxisAngle(ax, t).multiply(flat ? startTurn : turnOf(b)));
  };
}

/** The dots and lines that show where the bones are. */
export function createJoints() {
  const MAX = 300, group = new THREE.Group();
  const dots = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicMaterial({ depthTest: false, transparent: true, opacity: 0.95, toneMapped: false, fog: false }), MAX);
  dots.renderOrder = 866; dots.frustumCulled = false;
  const lineGeo = new THREE.BufferGeometry(); lineGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX * 6), 3));
  const lines = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true, opacity: 0.7, toneMapped: false, fog: false }));
  lines.renderOrder = 865; lines.frustumCulled = false;
  group.add(lines, dots);
  const m = new THREE.Matrix4(), col = new THREE.Color();
  let shown = []; // { i, p, r }
  return {
    group,
    update(rig, eye, k, hot) {
      shown = [];
      const pos = lineGeo.attributes.position; let n = 0;
      rig.forEach((r, i) => {
        if (r.hidden || shown.length >= MAX) return;
        const p = posOf(r.bone), d = p.distanceTo(eye);
        if (r.small && d > 1.6 * k) return; // fingers and toes only when you're close
        const on = hot.has(i), s = Math.min(d * (r.small ? 0.005 : 0.011), (r.small ? 0.012 : 0.05) * k) * (on ? 1.6 : 1);
        m.makeScale(s, s, s).setPosition(p); dots.setMatrixAt(shown.length, m);
        dots.setColorAt(shown.length, col.set(on ? '#ffd23f' : i === rig.hips ? '#83d63c' : '#1d9be6'));
        shown.push({ i, p, r: s });
        let u = r.up; while (u >= 0 && rig[u].hidden) u = rig[u].up;
        if (u >= 0) { const q = posOf(rig[u].bone); pos.setXYZ(n++, p.x, p.y, p.z); pos.setXYZ(n++, q.x, q.y, q.z); }
      });
      dots.count = shown.length; dots.instanceMatrix.needsUpdate = true; if (dots.instanceColor) dots.instanceColor.needsUpdate = true;
      lineGeo.setDrawRange(0, n); pos.needsUpdate = true;
    },
    /** The joint a ray points at, or null. */
    aim(o, d) {
      let best = null;
      for (const s of shown) {
        const v = s.p.clone().sub(o), along = v.dot(d);
        if (along <= 0) continue;
        const off = Math.sqrt(Math.max(0, v.lengthSq() - along * along)), a = off / along;
        if (off < Math.max(s.r * 1.6, along * 0.022) && (!best || a < best.a)) best = { i: s.i, dist: along, a };
      }
      return best;
    },
  };
}
