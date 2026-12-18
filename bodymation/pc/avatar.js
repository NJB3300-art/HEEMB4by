// Bodymation avatar: puts a 3D character over the tracked person and drives it.
// Works with VRM models (best), a built-in mannequin, and GLB files with a Mixamo-style skeleton (experimental).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import * as Kalidokit from 'kalidokit';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { autoRig } from './autorig.js?v=17';

// ---------------------------------------------------------------- scene
let renderer, scene, camera, holder, canvas;
let model = null;        // { kind, root, bone(name), setExpr(name, v), vrm?, torso, shoulderAboveHips }
let frameAspect = 16 / 9;

export function initAvatar(stage) {
  canvas = document.createElement('canvas');
  canvas.id = 'avatar';
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
  stage.appendChild(canvas);
  makeRenderer();
  watchContext();
  scene = new THREE.Scene();
  // Orthographic camera: the frame is 1 unit tall, so screen positions map straight onto the scene.
  camera = new THREE.OrthographicCamera(-0.5, 0.5, 0.5, -0.5, 0.01, 100);
  camera.position.set(0, 0, 10);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x444466, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(1, 2, 3);
  scene.add(sun);
  holder = new THREE.Group();
  holder.visible = false;
  scene.add(holder);
  useModel(buildMannequin());
  resize();
  new ResizeObserver(resize).observe(stage);
}

// Light on the graphics chip: no antialiasing, normal pixel size, and recover if the chip drops the context.
function makeRenderer() {
  renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, preserveDrawingBuffer: false, powerPreference: 'default' });
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
}
let lostAt = 0;
export let onAvatarMessage = () => {};
let onAvatarFail = () => location.reload();
export function setAvatarFail(fn) { onAvatarFail = fn; }
export function setAvatarMessage(fn) { onAvatarMessage = fn; }
function watchContext() {
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault();               // ask the browser to give it back
    lostAt = performance.now();
    onAvatarMessage('The graphics chip dropped the 3D model. Recovering...');
    // Chrome usually won't give a crashed page a new 3D surface, but a reload gets one.
    // If it isn't given back within 2 seconds, ask the page to save its state and reload.
    setTimeout(() => { if (lostAt) onAvatarFail(); }, 2000);
  });
  canvas.addEventListener('webglcontextrestored', () => { lostAt = 0; resize(); onAvatarMessage('3D model recovered.'); });
}

function resize() {
  const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1;
  renderer.setSize(w, h, false);
  // The video is drawn "contain" in the stage; match its shape so the model lines up with you.
  const stageAspect = w / h;
  let halfW, halfH;
  if (stageAspect > frameAspect) { halfH = 0.5; halfW = 0.5 * stageAspect; }
  else { halfW = 0.5 * frameAspect; halfH = halfW / stageAspect; }
  camera.left = -halfW; camera.right = halfW; camera.top = halfH; camera.bottom = -halfH;
  camera.updateProjectionMatrix();
}
export function setFrameAspect(a) { if (a && Math.abs(a - frameAspect) > 1e-3) { frameAspect = a; resize(); } }

function useModel(m) {
  if (model) { holder.remove(model.root); if (model.vrm) VRMUtils.deepDispose(model.root); }
  model = m;
  holder.add(m.root);
  holder.position.set(0, 0, 0); holder.scale.setScalar(1); holder.quaternion.identity();
  holder.updateMatrixWorld(true);
  // Measure the model's torso so it can be scaled to your body on screen.
  const p = n => { const b = m.bone(n); return b ? b.getWorldPosition(new THREE.Vector3()) : null; };
  const hips = p('hips'), lS = p('leftUpperArm'), rS = p('rightUpperArm');
  const sh = lS && rS ? lS.clone().add(rS).multiplyScalar(0.5) : (p('neck') || hips.clone().add(new THREE.Vector3(0, 0.45, 0)));
  m.hipsRest = hips.clone();
  m.shouldersRest = sh.clone();
  m.shoulderWidth = lS && rS ? Math.max(0.02, lS.distanceTo(rS)) : 0.35;
  m.torso = Math.max(0.05, sh.distanceTo(hips));
  m.shoulderAboveHips = sh.clone().sub(hips);
  m.rest = {};
  for (const n of ALL_BONES) { const b = m.bone(n); if (b) m.rest[n] = b.quaternion.clone(); }
  // Head size and centre, for when only your face is in view.
  const box = new THREE.Box3().setFromObject(m.root);
  const neckP = p('neck') || p('head') || sh;
  m.headHeight = Math.max(0.05, box.max.y - neckP.y);
  m.headCenterRest = neckP.clone().add(new THREE.Vector3(0, m.headHeight * 0.55, 0));
  m.restWorld = {};
  for (const n of ALL_BONES) { const b = m.bone(n); if (b) m.restWorld[n] = b.getWorldQuaternion(new THREE.Quaternion()); }
  placed = false;
}

// ---------------------------------------------------------------- built-in mannequin
// Built in the VRM 1.0 layout: facing +Z (towards you), its left arm along +X, T-pose.
function buildMannequin() {
  const root = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x8fb4ff, roughness: 0.55, metalness: 0.05 });
  const joint = new THREE.MeshStandardMaterial({ color: 0xffcc66, roughness: 0.5 });
  const bones = {};
  const mk = (name, parent, pos) => {
    const o = new THREE.Object3D(); o.name = name; o.position.copy(pos);
    (parent ? bones[parent] : root).add(o); bones[name] = o;
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.035, 16, 12), joint); o.add(s);
    return o;
  };
  // Capsule from a bone to its child, sitting in the bone's own space so it turns with it.
  const limb = (name, to, r) => {
    const len = to.length(); if (len < 1e-4) return;
    const g = new THREE.CapsuleGeometry(r, Math.max(0.001, len - 2 * r), 6, 12);
    const m = new THREE.Mesh(g, mat);
    m.position.copy(to).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().normalize());
    bones[name].add(m);
  };
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  mk('hips', null, V(0, 0.95, 0));
  mk('spine', 'hips', V(0, 0.12, 0));
  mk('chest', 'spine', V(0, 0.16, 0));
  mk('neck', 'chest', V(0, 0.2, 0));
  mk('head', 'neck', V(0, 0.08, 0));
  for (const [side, sx] of [['left', 1], ['right', -1]]) {
    mk(side + 'UpperArm', 'chest', V(0.17 * sx, 0.16, 0));
    mk(side + 'LowerArm', side + 'UpperArm', V(0.28 * sx, 0, 0));
    mk(side + 'Hand', side + 'LowerArm', V(0.25 * sx, 0, 0));
    mk(side + 'UpperLeg', 'hips', V(0.09 * sx, -0.05, 0));
    mk(side + 'LowerLeg', side + 'UpperLeg', V(0, -0.42, 0));
    mk(side + 'Foot', side + 'LowerLeg', V(0, -0.4, 0));
    limb(side + 'UpperArm', V(0.28 * sx, 0, 0), 0.045);
    limb(side + 'LowerArm', V(0.25 * sx, 0, 0), 0.04);
    limb(side + 'Hand', V(0.08 * sx, 0, 0), 0.035);
    limb(side + 'UpperLeg', V(0, -0.42, 0), 0.065);
    limb(side + 'LowerLeg', V(0, -0.4, 0), 0.05);
    limb(side + 'Foot', V(0, -0.03, 0.12), 0.04);
  }
  limb('hips', V(0, 0.12, 0), 0.11);
  limb('spine', V(0, 0.16, 0), 0.12);
  limb('chest', V(0, 0.17, 0), 0.13);
  limb('neck', V(0, 0.08, 0), 0.04);
  // Head with eyes and a mouth that follow your face.
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.11, 24, 18), mat);
  head.position.set(0, 0.1, 0); bones.head.add(head);
  const eyeMat = new THREE.MeshStandardMaterial({ color: 0x101018 });
  const eyes = {};
  for (const [side, sx] of [['left', 1], ['right', -1]]) {
    const e = new THREE.Mesh(new THREE.SphereGeometry(0.018, 12, 10), eyeMat);
    e.position.set(0.038 * sx, 0.12, 0.098); bones.head.add(e); eyes[side] = e;
  }
  const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.012, 0.01), new THREE.MeshStandardMaterial({ color: 0x8a2a3a }));
  mouth.position.set(0, 0.055, 0.105); bones.head.add(mouth);
  return {
    kind: 'mannequin', root,
    bone: n => bones[n] || null,
    setExpr: (n, v) => {
      if (n === 'blinkLeft') eyes.left.scale.y = 1 - 0.9 * v;
      if (n === 'blinkRight') eyes.right.scale.y = 1 - 0.9 * v;
      if (n === 'aa') mouth.scale.y = 1 + 4 * v;
      if (n === 'happy') mouth.scale.x = 1 + 0.5 * v;
    },
    flip: false
  };
}

// ---------------------------------------------------------------- loading your own model
// Any model: VRM files keep their own rig; everything else (GLB, GLTF, FBX, OBJ, with or without bones)
// gets an automatic skeleton fitted to its shape.
let lastSource = null, lastTurned = false;
function useRigged(source, turnAround) {
  const r = autoRig(source, { turnAround, autoFace: turnAround === undefined });
  lastSource = source; lastTurned = r.turned;
  useModel({ kind: 'rigged', root: r.root, bone: n => r.bones[n] || null, setExpr: () => {}, fix: r.fix, flip: false });
}
export function turnModelAround() {
  if (!lastSource) return 'Only auto-rigged models can be turned.';
  useRigged(lastSource, !lastTurned);
  return 'Model turned around.';
}
// Remember the last model in this browser (IndexedDB), so a reload or a crash brings it back.
function db() {
  return new Promise((ok, no) => {
    const r = indexedDB.open('bodymation', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('models');
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
}
async function saveModel(file) {
  try { const d = await db(); const buf = await file.arrayBuffer();
    await new Promise((ok, no) => { const t = d.transaction('models', 'readwrite'); t.objectStore('models').put({ name: file.name, buf }, 'last'); t.oncomplete = ok; t.onerror = () => no(t.error); });
  } catch (e) {}
}
export async function forgetModel() {
  try { const d = await db(); await new Promise(ok => { const t = d.transaction('models', 'readwrite'); t.objectStore('models').delete('last'); t.oncomplete = ok; t.onerror = ok; }); } catch (e) {}
}
export async function restoreModel() {
  try {
    const d = await db();
    const rec = await new Promise(ok => { const t = d.transaction('models').objectStore('models').get('last'); t.onsuccess = () => ok(t.result); t.onerror = () => ok(null); });
    if (!rec) return null;
    return await loadModelFile(new File([rec.buf], rec.name), { remember: false });
  } catch (e) { return null; }
}
export async function loadModelFile(file, { remember = true } = {}) {
  if (remember) saveModel(file);
  const url = URL.createObjectURL(file);
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  try {
    let source;
    if (ext === 'fbx') source = await new FBXLoader().loadAsync(url);
    else if (ext === 'obj') source = await new OBJLoader().loadAsync(url);
    else {
      const loader = new GLTFLoader();
      loader.register(p => new VRMLoaderPlugin(p));
      const gltf = await loader.loadAsync(url);
      const vrm = gltf.userData.vrm;
      if (vrm) {
        VRMUtils.removeUnnecessaryVertices(gltf.scene);
        VRMUtils.rotateVRM0(vrm);        // older VRM 0.x models face the other way; turn them to match
        vrm.scene.traverse(o => { o.frustumCulled = false; });
        lastSource = null;
        useModel({
          kind: 'vrm', vrm, root: vrm.scene,
          bone: n => vrm.humanoid.getNormalizedBoneNode(n),
          setExpr: (n, v) => { if (vrm.expressionManager) vrm.expressionManager.setValue(n, v); },
          flip: false
        });
        return `Loaded VRM model (${vrm.meta?.metaVersion === '0' ? 'VRM 0.x' : 'VRM 1.0'}) with its own skeleton and face.`;
      }
      source = gltf.scene;
    }
    useRigged(source);
    return `Loaded ${file.name} and fitted a skeleton to it` + (lastTurned ? ' (turned it to face you).' : '.') +
      ' If it faces the wrong way, press "Turn model around".';
  } finally {
    URL.revokeObjectURL(url);
  }
}
export const modelUsesFingers = () => !!(model && model.kind === 'vrm');
export function useMannequin() { forgetModel(); useModel(buildMannequin()); }

// ---------------------------------------------------------------- driving the model
const ALL_BONES = ['hips', 'spine', 'chest', 'neck', 'head',
  'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot'];
const PARENT_OF = { spine: 'hips', chest: 'spine', neck: 'chest', head: 'neck',
  leftUpperArm: 'chest', leftLowerArm: 'leftUpperArm', leftHand: 'leftLowerArm',
  rightUpperArm: 'chest', rightLowerArm: 'rightUpperArm', rightHand: 'rightLowerArm',
  leftUpperLeg: 'hips', leftLowerLeg: 'leftUpperLeg', leftFoot: 'leftLowerLeg',
  rightUpperLeg: 'hips', rightLowerLeg: 'rightUpperLeg', rightFoot: 'rightLowerLeg' };
const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Little'];
const SEGS = ['Proximal', 'Intermediate', 'Distal'];
// Kalidokit uses VRM 0.x names for the thumb; VRM 1.0 renamed them one step down.
const vrmFinger = (side, f, seg) => f === 'Thumb'
  ? side + 'Thumb' + ({ Proximal: 'Metacarpal', Intermediate: 'Proximal', Distal: 'Distal' })[seg]
  : side + f + seg;

// Relaxed pose used when a limb can't be seen: arms down, legs straight.
const RELAX = {
  leftUpperArm: new THREE.Euler(0, 0, -1.2), rightUpperArm: new THREE.Euler(0, 0, 1.2),
  leftLowerArm: new THREE.Euler(0, 0, -0.15), rightLowerArm: new THREE.Euler(0, 0, 0.15)
};
const relaxQ = n => new THREE.Quaternion().setFromEuler(RELAX[n] || new THREE.Euler());

// One Euro filter: holds still when you're still, follows instantly when you move.
class LP { constructor() { this.y = null; this.s = null; } f(v, a) { this.s = this.y === null ? v : a * v + (1 - a) * this.s; this.y = v; return this.s; } }
class OneEuro {
  constructor(minCutoff, beta) { this.mc = minCutoff; this.b = beta; this.x = new LP(); this.dx = new LP(); this.t = null; }
  a(c, dt) { const tau = 1 / (2 * Math.PI * c); return 1 / (1 + tau / dt); }
  f(v, t) {
    if (this.t === null) { this.t = t; this.x.f(v, 1); this.dx.f(0, 1); return v; }
    const dt = Math.max((t - this.t) / 1000, 1e-3); this.t = t;
    const d = this.dx.f((v - (this.x.y ?? v)) / dt, this.a(1, dt));
    return this.x.f(v, this.a(this.mc + this.b * Math.abs(d), dt));
  }
}
const rotFilters = {};
// Smooth a rotation target per bone. The head gets the steadiest setting (it wobbled when sitting still).
function steady(name, r, now) {
  if (!r) return r;
  let f = rotFilters[name];
  if (!f) {
    const head = name === 'neck' || name === 'head';
    const mk = () => new OneEuro(head ? 0.4 : 1.2, head ? 0.8 : 1.5);
    f = rotFilters[name] = { x: mk(), y: mk(), z: mk() };
  }
  return { x: f.x.f(r.x, now), y: f.y.f(r.y, now), z: f.z.f(r.z, now) };
}
const placeF = { x: new OneEuro(0.8, 2.0), y: new OneEuro(0.8, 2.0), s: new OneEuro(0.5, 0.5) };

// Kalidokit gives rotations for models facing away (VRM 0.x); turning them to face +Z flips X and Z.
const toQ = r => new THREE.Quaternion().setFromEuler(new THREE.Euler(-r.x, r.y, -r.z, 'XYZ'));

// Turn a bone towards a target, never faster than maxStep radians a frame, so a glitch can't snap it.
const MAX_STEP = 1.2;   // about 70 degrees per update: a real fast move gets through, a 180-degree glitch flip does not
function turn(name, target, lerp = 1.0) {
  const b = model && model.bone(name);
  if (!b || !target) return;
  let goal;
  if (model.fix) {
    // Auto-rigged: its bones point the way the model was made (arms out, down or anywhere between),
    // so convert from the standard T-pose rotation: parentFix * target * ownFix^-1.
    const fp = model.fix[PARENT_OF[name]], fs = model.fix[name];
    goal = (fp ? fp.clone() : new THREE.Quaternion()).multiply(target);
    if (fs) goal.multiply(fs.clone().invert());
  } else {
    const rest = model.rest[name] || new THREE.Quaternion();
    goal = rest.clone().multiply(target);
  }
  const angle = b.quaternion.angleTo(goal);
  if (angle < 1e-5) return;
  const step = Math.min(angle * lerp, MAX_STEP);
  b.quaternion.rotateTowards(goal, step);
}


// ---------------------------------------------------------------- direct driving (v16)
// Each bone is pointed at the next joint, using the tracked points as they appear on screen
// plus the tracker's depth. No angle-guessing step, so the model can't twist into poses the lines don't show.
const PERSON = {
  left:  { sh: 11, el: 13, wr: 15, hip: 23, kn: 25, an: 27, toe: 31, ear: 7 },
  right: { sh: 12, el: 14, wr: 16, hip: 24, kn: 26, an: 28, toe: 32, ear: 8 }
};
const CHILD = { leftUpperArm: 'leftLowerArm', leftLowerArm: 'leftHand', rightUpperArm: 'rightLowerArm', rightLowerArm: 'rightHand',
  leftUpperLeg: 'leftLowerLeg', leftLowerLeg: 'leftFoot', rightUpperLeg: 'rightLowerLeg', rightLowerLeg: 'rightFoot' };
const zFilters = [], facePtFilters = {};
const UP = new THREE.Vector3(0, 1, 0);

// Point a bone so the direction to its child joint matches dir (in the model's own space).
// Starts from the bone's rest pose every time, so nothing drifts or twists up over time.
function aim(name, dir, lerp = 0.75) {
  const b = model.bone(name), cn = CHILD[name], c = cn && model.bone(cn);
  if (!b || !c || !dir || dir.lengthSq() < 1e-10) return;
  const parentW = b.parent.getWorldQuaternion(new THREE.Quaternion());
  const base = parentW.clone().multiply(model.rest[name] || new THREE.Quaternion());
  const cur = c.position.clone().applyQuaternion(base).normalize();
  const delta = new THREE.Quaternion().setFromUnitVectors(cur, dir.clone().normalize());
  const goal = parentW.clone().invert().multiply(delta).multiply(base);
  const angle = b.quaternion.angleTo(goal);
  if (angle > 1e-5) b.quaternion.rotateTowards(goal, Math.min(angle * lerp, MAX_STEP));
}
// Set a bone's facing from a body frame (right/up/forward), relative to how it faced at rest.
function face3(name, frame, lerp = 0.6) {
  const b = model.bone(name);
  if (!b || !frame) return;
  const parentW = b.parent.getWorldQuaternion(new THREE.Quaternion());
  const goalW = frame.clone().multiply(model.restWorld[name] || new THREE.Quaternion());
  const goal = parentW.clone().invert().multiply(goalW);
  const angle = b.quaternion.angleTo(goal);
  if (angle > 1e-5) b.quaternion.rotateTowards(goal, Math.min(angle * lerp, MAX_STEP));
}
// Rotation that turns the rest frame (X right, Y up, Z towards you) into this one.
function frameFrom(xAxis, up) {
  const y = up.clone().normalize();
  const x = xAxis.clone().sub(y.clone().multiplyScalar(xAxis.dot(y))).normalize();
  if (!isFinite(x.x) || x.lengthSq() < 0.5) return null;
  const z = new THREE.Vector3().crossVectors(x, y);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

function headFrame(faceLm, mirror, now) {
  if (!faceLm || faceLm.length <= 454) return null;
  const A = frameAspect;
  const F = i => {
    if (!facePtFilters[i]) facePtFilters[i] = [new OneEuro(0.6, 0.6), new OneEuro(0.6, 0.6), new OneEuro(0.6, 0.6)];
    const f = facePtFilters[i], p = faceLm[i];
    return new THREE.Vector3(f[0].f((mirror ? 1 - p.x : p.x) * A, now), -f[1].f(p.y, now), -f[2].f(p.z * A, now));
  };
  const cheekA = F(454), cheekB = F(234);
  const side = mirror ? cheekB.clone().sub(cheekA) : cheekA.clone().sub(cheekB);
  return frameFrom(side, F(10).sub(F(152)));
}
// Only the face is visible: turn the head (within neck limits), keep the body upright, arms relaxed.
function driveHeadOnly(faceLm, mirror, now) {
  const body = new THREE.Quaternion();
  face3('hips', body, 0.2); face3('spine', body, 0.2); face3('chest', body, 0.2);
  for (const [b, d] of [['leftUpperArm', [0.25, -1, 0]], ['leftLowerArm', [0.1, -1, 0]], ['rightUpperArm', [-0.25, -1, 0]], ['rightLowerArm', [-0.1, -1, 0]],
                        ['leftUpperLeg', [0, -1, 0]], ['leftLowerLeg', [0, -1, 0]], ['rightUpperLeg', [0, -1, 0]], ['rightLowerLeg', [0, -1, 0]]])
    aim(b, new THREE.Vector3(...d), 0.12);
  let h = headFrame(faceLm, mirror, now);
  if (!h) return;
  const ang = 2 * Math.acos(Math.min(1, Math.abs(h.w)));
  if (ang > 1.22) h = new THREE.Quaternion().slerp(h, 1.22 / ang);
  face3('neck', new THREE.Quaternion().slerp(h, 0.5), 0.6);
  face3('head', h, 0.6);
}

function driveFromPoints(pts, raw, world, faceLm, mirror, now) {
  if (!model || !pts || !raw) return;
  const A = frameAspect;
  const inFrame = i => raw[i] && pts[i] && (raw[i].visibility ?? 1) >= 0.6 && raw[i].x >= 0 && raw[i].x <= 1 && raw[i].y >= 0 && raw[i].y <= 1;
  if (!inFrame(11) || !inFrame(12)) { driveHeadOnly(faceLm, mirror, now); return; }
  // Screen position (as you see it) in picture-height units, plus depth from the tracker's 3D estimate.
  const shW3 = Math.hypot(world[11].x - world[12].x, world[11].y - world[12].y, world[11].z - world[12].z) || 0.35;
  const sx = i => (mirror ? 1 - pts[i].x : pts[i].x) * A, sy = i => pts[i].y;
  const shW2 = Math.hypot(sx(11) - sx(12), sy(11) - sy(12)) || 0.1;
  const k = shW2 / shW3;   // metres -> picture units
  const P = i => {
    if (!zFilters[i]) zFilters[i] = new OneEuro(1.0, 0.8);
    const z = zFilters[i].f(world[i].z, now);
    return new THREE.Vector3(sx(i), -sy(i), -z * k * 0.8);   // depth slightly damped: it's the least reliable part
  };
  // On screen, the model's left side is the side of you that appears on the right.
  const L = mirror ? PERSON.right : PERSON.left, R = mirror ? PERSON.left : PERSON.right;
  const shL = P(L.sh), shR = P(R.sh), shMid = shL.clone().add(shR).multiplyScalar(0.5);
  const hipsSeen = inFrame(L.hip) && inFrame(R.hip);
  const hipMid = hipsSeen ? P(L.hip).add(P(R.hip)).multiplyScalar(0.5) : null;
  const up = hipMid ? shMid.clone().sub(hipMid) : UP.clone();

  // Body: hips face the way your hips face, chest the way your shoulders face.
  const chestF = frameFrom(shL.clone().sub(shR), up);
  const hipF = hipsSeen ? frameFrom(P(L.hip).sub(P(R.hip)), up) : chestF;
  if (hipF) face3('hips', hipF, 0.6);
  if (chestF && hipF) face3('spine', hipF.clone().slerp(chestF, 0.5), 0.6);
  if (chestF) face3('chest', chestF, 0.6);

  // Arms and legs: point each bone at the next joint. Limbs out of view relax (arms down, legs straight).
  const limb = (bone, a, b, relaxDir) => {
    if (inFrame(a) && inFrame(b)) aim(bone, P(b).sub(P(a)), 0.75);
    else aim(bone, relaxDir, 0.12);
  };
  const down = new THREE.Vector3(0, -1, 0);
  limb('leftUpperArm', L.sh, L.el, new THREE.Vector3(0.25, -1, 0));
  limb('leftLowerArm', L.el, L.wr, new THREE.Vector3(0.1, -1, 0));
  limb('rightUpperArm', R.sh, R.el, new THREE.Vector3(-0.25, -1, 0));
  limb('rightLowerArm', R.el, R.wr, new THREE.Vector3(-0.1, -1, 0));
  limb('leftUpperLeg', L.hip, L.kn, down);
  limb('leftLowerLeg', L.kn, L.an, down);
  limb('rightUpperLeg', R.hip, R.kn, down);
  limb('rightLowerLeg', R.kn, R.an, down);

  // Head: from the face (forehead-chin for up, cheek to cheek for sideways), kept within what a neck can do.
  let headF = headFrame(faceLm, mirror, now);
  if (headF && chestF) {
    // Never further than 70 degrees from the chest: that's where a "broken neck" starts.
    const rel = chestF.clone().invert().multiply(headF);
    const ang = 2 * Math.acos(Math.min(1, Math.abs(rel.w)));
    if (ang > 1.22) headF = chestF.clone().multiply(new THREE.Quaternion().slerp(rel, 1.22 / ang));
    face3('neck', chestF.clone().slerp(headF, 0.5), 0.6);
    face3('head', headF, 0.6);
  } else if (chestF) {
    face3('neck', chestF, 0.2); face3('head', chestF, 0.2);
  }
}

// Landmark helpers. Mirror view: flip left/right so the model copies what you see on screen.
const SWAP = [[1, 4], [2, 5], [3, 6], [7, 8], [9, 10], [11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22],
  [23, 24], [25, 26], [27, 28], [29, 30], [31, 32]];
function mirrorPose(lms, is3d) {
  if (!lms) return lms;
  const out = lms.map(p => ({ ...p, x: is3d ? -p.x : 1 - p.x }));
  for (const [a, b] of SWAP) { const t = out[a]; out[a] = out[b]; out[b] = t; }
  return out;
}
const vis = (lms, ids, min = 0.6) => lms && ids.every(i => (lms[i].visibility ?? 1) >= min && lms[i].y >= 0 && lms[i].y <= 1 && lms[i].x >= 0 && lms[i].x <= 1);

let placed = false, lastSeen = 0, glitches = 0;
const pos = new THREE.Vector3(), tmp = new THREE.Vector3();
let scale = 1;

/**
 * Call once per video frame.
 * pose2d/world: tracker landmarks (unmirrored). face: face landmarks. blend: {name: 0..1} after the scan baseline.
 * hands: [{lm, side:'left'|'right'}] in person terms. mirror: the view is mirrored.
 */
export function updateAvatar({ pose2d, poseSmooth, world, face, blend, hands, mirror, show, videoW, videoH, render = true }) {
  if (!renderer) return;
  if (videoW && videoH) setFrameAspect(videoW / videoH);
  const now = performance.now();
  if (lostAt) return;   // drawing surface is being recovered
  if (!show) { holder.visible = false; renderer.render(scene, camera); return; }

  if (pose2d && world) {
    lastSeen = now;
    const disp = mirror ? pose2d.map(p => ({ ...p, x: 1 - p.x })) : pose2d;
    // Drive the model straight from the same smoothed points the tracking lines use:
    // each bone points along the line between the two joints it connects.
    driveFromPoints(poseSmooth || pose2d, pose2d, world, face, mirror, now);
    placeOverlay(disp, face, mirror);
  } else if (now - lastSeen > 1500) {
    holder.visible = false;
  }

  if (blend) {
    // In a mirrored view your left eye is on the model's right side.
    const bl = blend.eyeBlinkLeft ?? 0, br = blend.eyeBlinkRight ?? 0;
    model.setExpr('blinkLeft', mirror ? br : bl);
    model.setExpr('blinkRight', mirror ? bl : br);
    model.setExpr('aa', Math.min(1, (blend.jawOpen ?? 0) * 1.3));
    model.setExpr('happy', ((blend.mouthSmileLeft ?? 0) + (blend.mouthSmileRight ?? 0)) / 2);
    model.setExpr('ou', blend.mouthPucker ?? 0);
  }

  // Fingers (VRM and mannequin hands only turn at the wrist; VRM models get full fingers).
  if (hands && model.kind === 'vrm') {
    for (const h of hands) {
      // Same selfie rule as the body: on screen, your hand and the model's hand are on the same side.
      const flip = s => (s === 'left' ? 'right' : 'left');
      const lm = mirror ? h.lm : h.lm.map(p => ({ ...p, x: 1 - p.x }));
      const modelSide = mirror ? flip(h.side) : h.side;
      const K = modelSide === 'left' ? 'Left' : 'Right';
      let r = null;
      try { r = Kalidokit.Hand.solve(lm, K); } catch (e) {}
      if (!r) continue;
      for (const f of FINGERS) for (const seg of SEGS) {
        const v = r[K + f + seg];
        if (v) turn(vrmFinger(modelSide, f, seg), toQ(v), 0.6);
      }
    }
  }

  if (model.vrm) model.vrm.update(1 / 30);
  if (render) renderer.render(scene, camera);
}

// Size the model to you and stand it where you are on screen.
// Only joints really inside the picture count: when you're close to the camera your hips are below
// the frame and the tracker only guesses them, so the model is anchored at your shoulders instead.
function placeOverlay(p2, faceLm, mirror) {
  const A = frameAspect;
  const S = p => new THREE.Vector3((p.x - 0.5) * A, 0.5 - p.y, 0);     // screen point -> scene point
  const ok = i => (p2[i].visibility ?? 1) >= 0.65 && p2[i].x >= 0 && p2[i].x <= 1 && p2[i].y >= 0 && p2[i].y <= 1;
  if (!ok(11) || !ok(12)) { if (faceLm) placeByFace(faceLm, mirror); return; }
  const shL = S(p2[11]), shR = S(p2[12]);
  // Don't appear for a phantom: before showing, the tracker must be very sure, and the person
  // must be a real size (shoulders at least 4% of the picture's height apart).
  if (!holder.visible) {
    const sure = i => (p2[i].visibility ?? 1) >= 0.9;
    if (!sure(11) || !sure(12) || !sure(0) || shL.distanceTo(shR) < 0.04) return;
  }
  const sh = shL.clone().add(shR).multiplyScalar(0.5);
  // One steady measure every frame: your shoulder width (always in view when the model is).
  const targetScale = shL.distanceTo(shR) / model.shoulderWidth;
  // A sudden jump in size in one frame is a tracking glitch: ignore it.
  if (placed && (targetScale > scale * 1.5 || targetScale < scale * 0.6)) { glitches++; if (glitches < 6) return; }
  glitches = 0;
  const now = performance.now();
  // Shrinking is held back (turning sideways narrows your shoulders but you didn't get smaller).
  const want = placed && targetScale < scale ? scale + (targetScale - scale) * 0.15 : targetScale;
  scale = placeF.s.f(want, now);
  placed = true;
  // Put the model's shoulders on your shoulders.
  tmp.copy(model.shouldersRest).multiplyScalar(scale);
  const targetPos = sh.clone().sub(tmp);
  pos.set(placeF.x.f(targetPos.x, now), placeF.y.f(targetPos.y, now), 0);
  holder.scale.setScalar(scale);
  holder.position.copy(pos);
  holder.visible = true;
}

// Only your face is in view (sitting close to the camera): size the model's head to your face
// and put it on your face. Forehead-to-chin is about 0.6 of a head's height.
function placeByFace(faceLm, mirror) {
  if (!faceLm || faceLm.length < 153) return;
  const A = frameAspect;
  const S = p => new THREE.Vector3(((mirror ? 1 - p.x : p.x) - 0.5) * A, 0.5 - p.y, 0);
  const top = S(faceLm[10]), chin = S(faceLm[152]);
  const faceH = top.distanceTo(chin);
  if (faceH < 0.03) return;
  const now = performance.now();
  scale = placeF.s.f(faceH / (0.6 * model.headHeight), now);
  placed = true;
  const centre = top.clone().add(chin).multiplyScalar(0.5);
  tmp.copy(model.headCenterRest).multiplyScalar(scale);
  const targetPos = centre.sub(tmp);
  pos.set(placeF.x.f(targetPos.x, now), placeF.y.f(targetPos.y, now), 0);
  holder.scale.setScalar(scale);
  holder.position.copy(pos);
  holder.visible = true;
}

// For testing: pose a model straight from landmarks without a camera.
export const _debug = { get model() { return model; }, scene: () => scene, render: () => renderer.render(scene, camera) };
