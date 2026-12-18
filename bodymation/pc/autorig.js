// Bodymation auto-rig: gives any humanoid model a skeleton, even if it came with no bones.
// It reads the model's shape, places joints at body proportions, and works out which bone moves
// each part of the mesh. Best with a character standing upright, arms out (T-pose) or down (A-pose).
import * as THREE from 'three';

const V = (x, y, z) => new THREE.Vector3(x, y, z);

// Bones and their parents. Each bone also has a "tip" (where it points) used for skinning.
const PARENT = {
  hips: null, spine: 'hips', chest: 'spine', neck: 'chest', head: 'neck',
  leftUpperArm: 'chest', leftLowerArm: 'leftUpperArm', leftHand: 'leftLowerArm',
  rightUpperArm: 'chest', rightLowerArm: 'rightUpperArm', rightHand: 'rightLowerArm',
  leftUpperLeg: 'hips', leftLowerLeg: 'leftUpperLeg', leftFoot: 'leftLowerLeg',
  rightUpperLeg: 'hips', rightLowerLeg: 'rightUpperLeg', rightFoot: 'rightLowerLeg'
};
const ORDER = Object.keys(PARENT);
const LEFT = n => n.startsWith('left'), RIGHT = n => n.startsWith('right');

/**
 * Turn a loaded model into a rigged one.
 * turnAround: the model faces away from you, so spin it first.
 * Returns { root, bones, fix } where fix[name] is the turn from a standard T-pose bone to this model's bone.
 */
export function autoRig(source, { turnAround = false, autoFace = true } = {}) {
  source.updateMatrixWorld(true);

  // 1) Copy every mesh's shape into one shared space (its pose as loaded, ignoring any old skeleton).
  const parts = [];
  source.traverse(o => {
    if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) return;
    const g = o.geometry.clone();
    for (const k of Object.keys(g.attributes)) if (k === 'skinIndex' || k === 'skinWeight') g.deleteAttribute(k);
    g.morphAttributes = {};
    g.applyMatrix4(o.matrixWorld);
    parts.push({ geometry: g, material: o.material });
  });
  if (!parts.length) throw new Error('this file has no 3D mesh in it.');

  // 2) Stand it up and face it towards you.
  let box = new THREE.Box3();
  for (const p of parts) { p.geometry.computeBoundingBox(); box.union(p.geometry.boundingBox); }
  let size = box.getSize(new THREE.Vector3());
  const fixUp = new THREE.Matrix4();
  if (size.z > size.y * 1.15 && size.z >= size.x) fixUp.makeRotationX(-Math.PI / 2);   // exported lying down (Z-up)
  if (turnAround) fixUp.premultiply(new THREE.Matrix4().makeRotationY(Math.PI));
  box = new THREE.Box3();
  for (const p of parts) { p.geometry.applyMatrix4(fixUp); p.geometry.computeBoundingBox(); box.union(p.geometry.boundingBox); }
  // Put the feet on the floor at the centre.
  const c = box.getCenter(new THREE.Vector3());
  const shift = new THREE.Matrix4().makeTranslation(-c.x, -box.min.y, -c.z);
  box = new THREE.Box3();
  for (const p of parts) { p.geometry.applyMatrix4(shift); p.geometry.computeBoundingBox(); box.union(p.geometry.boundingBox); }
  size = box.getSize(new THREE.Vector3());
  const H = size.y;

  // Split each mesh into its connected pieces (a skirt, a sleeve, a body...). A piece that hangs
  // between the legs (skirt, dress, coat tail) follows the hips below the waist, never an arm or leg.
  // Pants have a gap between the legs, so they still follow the legs.
  function pieces(geo) {
    const pos = geo.attributes.position, n = pos.count, parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const join = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
    // Vertices at the same spot (split for UV seams) belong together.
    const q = 1e-4 * H, seen = new Map();
    for (let i = 0; i < n; i++) {
      const key = Math.round(pos.getX(i) / q) + ',' + Math.round(pos.getY(i) / q) + ',' + Math.round(pos.getZ(i) / q);
      const j = seen.get(key); if (j === undefined) seen.set(key, i); else join(i, j);
    }
    const ix = geo.index;
    if (ix) for (let t = 0; t + 2 < ix.count; t += 3) { join(ix.getX(t), ix.getX(t + 1)); join(ix.getX(t), ix.getX(t + 2)); }
    else for (let t = 0; t + 2 < n; t += 3) { join(t, t + 1); join(t, t + 2); }
    const lowMid = new Set(), upperOuter = new Set();
    for (let i = 0; i < n; i++) {
      const x = pos.getX(i), y = pos.getY(i), r = find(i);
      if (Math.abs(x) < 0.03 * H && y < 0.44 * H && y > 0.12 * H) lowMid.add(r);
      if (Math.abs(x) > 0.1 * H && y > 0.69 * H) upperOuter.add(r);
    }
    // 'skirt': hangs between the legs, no sleeves. 'coat': hangs between the legs and has sleeves.
    return i => { const r = find(i); return lowMid.has(r) ? (upperOuter.has(r) ? 'coat' : 'skirt') : null; };
  }
  for (const p of parts) p.kindOf = pieces(p.geometry);

  // All vertex positions, for measuring the body (each remembers if it's on a skirt or coat).
  const pts = [];
  for (const p of parts) {
    const a = p.geometry.attributes.position;
    const step = Math.max(1, Math.floor(a.count / 40000));   // sample big meshes
    for (let i = 0; i < a.count; i += step) { const q = V(a.getX(i), a.getY(i), a.getZ(i)); q.kind = p.kindOf(i); pts.push(q); }
  }


  // 3) Find the joints from the shape.
  const midZ = (filter) => { let s = 0, n = 0; for (const p of pts) if (filter(p)) { s += p.z; n++; } return n ? s / n : 0; };
  const torsoZ = midZ(p => p.y > 0.45 * H && p.y < 0.8 * H && Math.abs(p.x) < 0.1 * H);
  const J = {};
  J.hips = V(0, 0.52 * H, torsoZ);
  J.spine = V(0, 0.6 * H, torsoZ);
  J.chest = V(0, 0.69 * H, torsoZ);
  J.neck = V(0, 0.82 * H, torsoZ);
  J.head = V(0, 0.87 * H, midZ(p => p.y > 0.85 * H));
  const headTop = V(0, H, J.head.z);

  // Legs: the middle of each leg's vertices low down.
  for (const [side, sx] of [['left', 1], ['right', -1]]) {
    let sxs = 0, szs = 0, n = 0;
    for (const p of pts) if (p.y < 0.35 * H && p.y > 0.08 * H && p.x * sx > 0.01 * H) { sxs += p.x; szs += p.z; n++; }
    const lx = n ? sxs / n : 0.09 * H * sx, lz = n ? szs / n : torsoZ;
    J[side + 'UpperLeg'] = V(lx * 0.9, 0.49 * H, torsoZ);
    J[side + 'LowerLeg'] = V(lx, 0.27 * H, lz);
    J[side + 'Foot'] = V(lx, 0.045 * H, lz);
    // Toe: the foot sticks out further in front than behind, which also tells us which way it faces.
    let front = null, back = null;
    for (const p of pts) {
      if (p.y > 0.06 * H || p.x * sx <= 0) continue;
      if (!front || p.z > front.z) front = p.clone();
      if (!back || p.z < back.z) back = p.clone();
    }
    const fwd = front && back ? (front.z - lz) >= (lz - back.z) : true;
    J[side + 'Toe'] = fwd ? (front || V(lx, 0.01 * H, lz + 0.08 * H)) : (back || V(lx, 0.01 * H, lz - 0.08 * H));
    J[side + 'FacesBack'] = !fwd;
  }

  // Both feet point away from you: the model is facing backwards, so turn it and start again.
  if (autoFace && J.leftFacesBack && J.rightFacesBack) {
    for (const p of parts) p.geometry.dispose();
    return autoRig(source, { turnAround: !turnAround, autoFace: false });
  }

  // Arms: shoulder at the top corner of the chest, then follow the arm out to its furthest point.
  for (const [side, sx] of [['left', 1], ['right', -1]]) {
    const shoulder = V(0.1 * H * sx, 0.8 * H, torsoZ);
    // The hand tip is the vertex furthest from the shoulder, among points clearly outside the torso.
    let tip = null, best = -1;
    for (const p of pts) {
      if (p.x * sx < 0.14 * H || p.y < 0.38 * H) continue;
      if (p.kind === 'skirt' || (p.kind === 'coat' && p.y < 0.52 * H)) continue;   // a hand is never on a skirt or coat tail
      const d = p.distanceTo(shoulder);
      if (d > best) { best = d; tip = p; }
    }
    if (!tip || best < 0.15 * H) tip = V(0.45 * H * sx, 0.8 * H, torsoZ);   // no arm found: assume a T-pose
    const dir = tip.clone().sub(shoulder);
    J[side + 'UpperArm'] = shoulder;
    J[side + 'LowerArm'] = shoulder.clone().addScaledVector(dir, 0.44);
    J[side + 'Hand'] = shoulder.clone().addScaledVector(dir, 0.8);
    J[side + 'Tip'] = tip.clone();
  }

  // Where each bone points: its child joint, or an end point.
  const TIP = {
    hips: J.spine, spine: J.chest, chest: J.neck, neck: J.head, head: headTop,
    leftUpperArm: J.leftLowerArm, leftLowerArm: J.leftHand, leftHand: J.leftTip,
    rightUpperArm: J.rightLowerArm, rightLowerArm: J.rightHand, rightHand: J.rightTip,
    leftUpperLeg: J.leftLowerLeg, leftLowerLeg: J.leftFoot, leftFoot: J.leftToe,
    rightUpperLeg: J.rightLowerLeg, rightLowerLeg: J.rightFoot, rightFoot: J.rightToe
  };

  // 4) Build the skeleton. Bones start unrotated; each is placed at its joint.
  const bones = {};
  for (const n of ORDER) {
    const b = new THREE.Bone(); b.name = n;
    const par = PARENT[n];
    b.position.copy(J[n]).sub(par ? J[par] : V(0, 0, 0));
    bones[n] = b;
    if (par) bones[par].add(b);
  }
  const root = new THREE.Group();
  root.add(bones.hips);
  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(ORDER.map(n => bones[n]));

  // How this model's limbs differ from a standard T-pose (arms out along X, legs straight down).
  const STANDARD = n => n.includes('Arm') || n.includes('Hand') ? V(LEFT(n) ? 1 : -1, 0, 0)
    : n.includes('Leg') ? V(0, -1, 0) : null;
  const fix = {};
  for (const n of ORDER) {
    const std = STANDARD(n);
    if (!std) continue;
    const actual = TIP[n].clone().sub(J[n]);
    if (actual.lengthSq() < 1e-10) continue;
    fix[n] = new THREE.Quaternion().setFromUnitVectors(std, actual.normalize());
  }

  // 5) Skin: each vertex follows its nearest bones, blended by distance.
  //    Limb bones only take vertices that are really part of that limb (close to it, along its length).
  //    Clothing that hangs near a hand (skirts, coat tails) or flares out past a leg stays with the body.
  const segs = ORDER.map((n, i) => ({ i, n, a: J[n], b: TIP[n], limb: /Arm|Hand|Leg|Foot/.test(n) }));
  const closest = new THREE.Vector3(), line = new THREE.Line3();
  const shoulderX = Math.abs(J.leftUpperArm.x);
  // Measure each limb's thickness from the mesh itself (so puffy sleeves still count as arm).
  const DEFAULT_R = n => (/UpperArm/.test(n) ? 0.065 : /LowerArm/.test(n) ? 0.055 : /Hand/.test(n) ? 0.06
    : /UpperLeg/.test(n) ? 0.1 : /LowerLeg/.test(n) ? 0.075 : 0.07) * H;
  const along = (s, v) => { const ab = s.b.clone().sub(s.a); return v.clone().sub(s.a).dot(ab) / Math.max(1e-9, ab.lengthSq()); };
  for (const sg of segs) {
    if (!sg.limb) continue;
    const ds = [];
    line.set(sg.a, sg.b);
    for (const v of pts) {
      if ((LEFT(sg.n) && v.x < 0) || (RIGHT(sg.n) && v.x > 0)) continue;
      if (/Arm|Hand/.test(sg.n) && v.kind) continue;
      const t = along(sg, v); if (t < 0.3 || t > 0.7) continue;
      line.closestPointToPoint(v, true, closest); const d = closest.distanceTo(v);
      if (d < 0.13 * H) ds.push(d);
    }
    ds.sort((x, y) => x - y);
    const pr = ds.length > 20 ? ds[Math.floor(ds.length * 0.2)] : DEFAULT_R(sg.n) / 1.3;
    sg.r = Math.min((/Leg/.test(sg.n) ? 0.11 : 0.07) * H, Math.max(0.03 * H, pr * 1.3));
  }
  const BODY_ONLY = new Set(['hips', 'spine', 'chest', 'neck', 'head']);
  for (const p of parts) {
    const pos = p.geometry.attributes.position;
    const idx = new Uint16Array(pos.count * 4), wts = new Float32Array(pos.count * 4);
    const v = new THREE.Vector3();
    for (let k = 0; k < pos.count; k++) {
      v.set(pos.getX(k), pos.getY(k), pos.getZ(k));
      const kind = p.kindOf(k);
      // Skirts never follow arms or legs. Coats: sleeves (above the waist) follow arms, tails follow the hips.
      const hanging = kind === 'skirt' || (kind === 'coat' && v.y < J.hips.y);
      const coatTop = kind === 'coat' && !hanging;
      const cand = [];
      for (const sg of segs) {
        // Keep sides apart so the left leg never pulls on the right leg.
        if (LEFT(sg.n) && v.x < -0.02 * H) continue;
        if (RIGHT(sg.n) && v.x > 0.02 * H) continue;
        line.set(sg.a, sg.b); line.closestPointToPoint(v, true, closest);
        const d = closest.distanceTo(v);
        if (hanging && !BODY_ONLY.has(sg.n)) {
          continue;
        }
        if (coatTop && /Leg|Foot/.test(sg.n)) continue;
        if (sg.limb) {
          const t = along(sg, v);
          const isArm = /Arm|Hand/.test(sg.n);
          // Only the limb itself: within its thickness, and not past its ends (so a skirt below a hand is not "hand").
          if (d > sg.r) continue;
          if (t < (isArm ? -0.1 : -0.2) || t > (isArm ? 1.08 : 1.2)) continue;
          if (isArm && Math.abs(v.x) < shoulderX * 0.85 && v.y < J.chest.y) continue;
        }
        cand.push([sg.i, d * d]);
      }
      if (!cand.length) cand.push([0, 1]);   // nothing fits: stay with the hips
      cand.sort((x, y) => x[1] - y[1]);
      const top = cand.slice(0, 2);
      let sum = 0; const w = top.map(([, d]) => { const x = 1 / (d + 1e-6 * H * H); sum += x; return x; });
      for (let j = 0; j < top.length; j++) { idx[k * 4 + j] = top[j][0]; wts[k * 4 + j] = w[j] / sum; }
      // Small blend only: a vertex mostly follows one bone, which keeps clothes from smearing.
      if (top.length === 2 && wts[k * 4 + 1] < 0.25) { wts[k * 4] = 1; wts[k * 4 + 1] = 0; }
    }
    p.geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
    p.geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wts, 4));
    const mesh = new THREE.SkinnedMesh(p.geometry, p.material);
    mesh.frustumCulled = false;
    root.add(mesh);
    mesh.bind(skeleton, new THREE.Matrix4());
  }
  return { root, bones, fix, height: H, turned: turnAround, radii: Object.fromEntries(segs.filter(x => x.limb).map(x => [x.n, x.r / H])) };
}
