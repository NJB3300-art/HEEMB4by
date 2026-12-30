// heemb4by VR – stand inside the 3D scene with a headset and draw right on the scene: ink lands on
// whatever you point at, like in the normal app. (Or on a floating board, if you'd rather.)
// Drawings are the same "sheets" the normal app uses, so everything made in VR shows up
// on the timeline, in the project file and in exported videos (and the other way round).
import * as THREE from 'three';
import { createPanel } from './vrpanel.js';
import { createJoints, holdBone } from './poser.js';
import { createAvatar } from './avatar.js';

const MW = 1024, MH = 1576;       // menu picture, in pixels
const MENU_W = 0.36;              // menu width, in metres
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const DEAD = 0.18;                // thumbstick dead zone

export function createVR(app) {
  const { renderer, scene, proj, brush } = app;
  const vr = { active: false, enter, exit, toast: (m) => { note = m; noteUntil = performance.now() + 2600; } };

  let session = null, note = '', noteUntil = 0, placed = false, last = 0, frameNo = 0;
  let hand = app.recall('vrHand', 'right');           // the hand that draws
  let whitePaper = app.recall('vrPaper', false);
  // where ink goes: 'world' stands on what you point at, 'surface' lies flat on it, 'board' is a floating board
  let drawOn = app.recall('vrDraw', 'world');
  let smoothTurn = app.recall('vrTurn', 'smooth') !== 'steps';
  let turnV = 0;                                      // how fast you're turning right now
  const walkV = new THREE.Vector3(); let riseV = 0;
  let boardM = new THREE.Matrix4();                   // where the board is when the frame has no drawing yet
  const joints = createJoints(), held = new Map();    // bones being held: controller -> what to do as it moves
  let boneMode = app.recall('vrBones', 'pull');
  let gripPress = null, sizing = null, gizDrag = null, world = null, projKey = '';     // handle being dragged, world being held
  let drawingWith = null, pressing = null, grab = null, snapReady = true, oldShadowAuto = true, skyRound = null;
  const btnWas = new Map();
  const headM = new THREE.Matrix4(), headP = new THREE.Vector3(), headQ = new THREE.Quaternion();

  /* ---------- you: a rig that carries the headset and both controllers.
     It has its own camera, so the camera that films the animation is never touched. */
  const rig = new THREE.Group();
  const cam = new THREE.PerspectiveCamera(70, 1, 0.03, 2000);
  rig.add(cam);
  const ctrls = [0, 1].map((i) => {
    const c = renderer.xr.getController(i);
    c.userData = { i, handed: 'none', src: null };
    const ray = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]),
      new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.75, toneMapped: false, fog: false }));
    ray.renderOrder = 950;
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.014, 0.12, 16).rotateX(Math.PI / 2).translate(0, 0, 0.05),
      new THREE.MeshStandardMaterial({ color: '#e9f6ff', roughness: 0.25, metalness: 0.1, transparent: true }));
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.011, 0.034, 16).rotateX(-Math.PI / 2).translate(0, 0, -0.027),
      new THREE.MeshBasicMaterial({ color: '#1d1d24', toneMapped: false, transparent: true }));
    body.renderOrder = 940; tip.renderOrder = 941; // your pen is never hidden by a drawing
    c.add(ray, body, tip);
    Object.assign(c.userData, { ray, body, tip });
    c.addEventListener('connected', (e) => { c.userData.src = e.data; c.userData.handed = e.data.handedness; });
    c.addEventListener('disconnected', () => {
      c.userData.src = null;
      if (drawingWith === c) finishStroke();
      if (pressing?.c === c) pressing = null;
      if (gizDrag === c) dropHandle();
      dropBone(c);
      release(c);
    });
    c.addEventListener('selectstart', () => press(c));
    c.addEventListener('select', () => { // buttons on the panels work when you let go, which is when browsers allow files, keyboard and downloads
      letGo(c);
    });
    c.addEventListener('selectend', () => { if (held.has(c)) { dropBone(c); return; } if (drawingWith === c) finishStroke(); if (gizDrag === c) dropHandle(); if (pressing?.c === c) liftPress(); });
    c.addEventListener('squeezestart', () => take(c));
    c.addEventListener('squeezeend', () => {
      if (held.has(c)) { dropBone(c); return; }
      if (gripPress === c) { gripPress = null; letGo(c); if (pressing?.c === c) liftPress(); return; }
      if (gizDrag === c) dropHandle();
      release(c);
    });
    rig.add(c);
    return c;
  });

  /* ---------- the board */
  const board = new THREE.Group();
  board.matrixAutoUpdate = false;
  const paper = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false, toneMapped: false, fog: false }));
  paper.renderOrder = 40;
  const edge = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([x, y]) => new THREE.Vector3(x, y, 0))),
    new THREE.LineBasicMaterial({ color: '#39b6ff', toneMapped: false, fog: false }));
  edge.renderOrder = 41;
  const live = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide, depthWrite: false, toneMapped: false, fog: false }));
  live.renderOrder = 800;
  const ringPts = Array.from({ length: 40 }, (_, i) => new THREE.Vector3(Math.cos((i / 40) * Math.PI * 2), Math.sin((i / 40) * Math.PI * 2), 0));
  const ring = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(ringPts), new THREE.LineBasicMaterial({ color: '#0a6fc2', depthTest: false, transparent: true, toneMapped: false, fog: false }));
  ring.renderOrder = 810;
  board.add(paper, edge, live, ring);

  /* ---------- a little camera showing where the shot is filmed from */
  const shot = app.makeCamBody();
  shot.scale.setScalar(0.5);
  const shotLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#ffd23f', toneMapped: false, fog: false }));
  shot.add(shotLines);
  let shotFov = 0;

  /* ---------- what you see inside a camera: the edges of its picture, with everything outside dimmed */
  const finder = new THREE.Group();
  const flat = (color, opacity) => new THREE.MeshBasicMaterial({ color, opacity, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false, side: THREE.DoubleSide });
  const dim = flat('#04121f', 0.62), white = flat('#ffffff', 0.95);
  const tagC = document.createElement('canvas'); tagC.width = 512; tagC.height = 72;
  const tagT = new THREE.CanvasTexture(tagC); tagT.colorSpace = THREE.SRGBColorSpace;
  const tag = new THREE.Mesh(new THREE.PlaneGeometry(1, 72 / 512), new THREE.MeshBasicMaterial({ map: tagT, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false }));
  let finderKey = '', hopCam = null, hopRel = new THREE.Matrix4(), hopFrom = null;
  function drawFinder(name, fov) {
    const key = `${name}|${fov}|${proj.W}x${proj.H}`;
    if (key === finderKey) return;
    finderKey = key;
    for (const m of [...finder.children]) { finder.remove(m); if (m !== tag) m.geometry.dispose(); }
    const D = 2.5, y = Math.tan(THREE.MathUtils.degToRad(fov) / 2) * D, x = y * proj.W / proj.H, F = 14, t = 0.012;
    const box = (x0, y0, x1, y1, mat, order) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, y1 - y0), mat); m.position.set((x0 + x1) / 2, (y0 + y1) / 2, -D); m.renderOrder = order; m.frustumCulled = false; finder.add(m); };
    box(-F, y, F, F, dim, 880); box(-F, -F, F, -y, dim, 880); box(-F, -y, -x, y, dim, 880); box(x, -y, F, y, dim, 880);
    box(-x, y - t, x, y, white, 881); box(-x, -y, x, -y + t, white, 881); box(-x, -y, -x + t, y, white, 881); box(x - t, -y, x, y, white, 881);
    box(-0.06, -t / 3, 0.06, t / 3, white, 881); box(-t / 3, -0.06, t / 3, 0.06, white, 881);
    const c = tagC.getContext('2d'); c.clearRect(0, 0, 512, 72);
    c.fillStyle = 'rgba(4,18,31,0.75)'; c.beginPath(); c.roundRect(0, 0, 512, 72, 30); c.fill();
    c.fillStyle = '#ff4d4d'; c.beginPath(); c.arc(40, 36, 14, 0, 7); c.fill();
    c.fillStyle = '#fff'; c.font = '600 38px Hind, "Segoe UI", sans-serif'; c.textBaseline = 'middle'; c.fillText(name, 68, 39, 430);
    tagT.needsUpdate = true;
    const w = Math.min(0.9, x * 0.6); tag.scale.set(w, w, 1); tag.position.set(-x + w / 2 + 0.05, y - w * 72 / 1024 - 0.05, -D); tag.renderOrder = 882; finder.add(tag);
  }
  /* ---------- hop in model: you are the character. See avatar.js for how your moves become its moves. */
  let be = null;
  const BEHIND = 2.4;
  const flatDir = (q) => { const f = new THREE.Vector3(0, 0, -1).applyQuaternion(q).setY(0); return f.lengthSq() > 0.01 ? f.normalize() : new THREE.Vector3(0, 0, -1).applyQuaternion(rig.quaternion).setY(0).normalize(); };
  function beModel(m) {
    if (be) return;
    m = m || app.pickedModel() || app.people().map((x) => ({ x, d: x.root.position.distanceTo(headP) })).sort((a, b) => a.d - b.d)[0]?.x;
    if (!m) { vr.toast('Import a character with bones first (Files tab)'); return; }
    if (app.playing()) app.stop();
    if (app.hoppedCam()) app.hopOut();
    if (app.tool() === 'camera') app.setTool('brush');
    const { was, base, now } = app.beStart(m);
    let me = null;
    try { me = createAvatar(m.rig, m.root, base); } catch (e) { console.warn('hop in', e); }
    if (!me) { app.beStop(m, was, false); vr.toast(`Can't tell which bones are ${m.name}'s head and hands`); return; }
    be = { m, me, was, size: rig.scale.x, behind: null, rec: null, wrote: false, kept: false, floor: me.start.floor, tallFor: 0 };
    fitSize();
    // your eyes go where its eyes are, looking the way it looks
    const s = me.start, lyaw = new THREE.Euler().setFromRotationMatrix(headLocal, 'YXZ').y, lp = new THREE.Vector3().setFromMatrixPosition(headLocal);
    rig.quaternion.setFromAxisAngle(UP, s.yaw - lyaw);
    rig.position.copy(s.p).sub(lp.multiplyScalar(rig.scale.x).applyQuaternion(rig.quaternion)).setY(be.floor);
    rig.updateMatrixWorld(true); eyes();
    walkV.set(0, 0, 0); turnV = riseV = 0; plan = null;
    if (app.poseLocked(m)) {
      be.lock = be.lockIn = true; me.lockTo(now.bones, now.p, now.q); sitIn();
      vr.toast(`${m.name}'s pose is locked. Your head is free. Double-click a trigger to free that arm.`); return;
    }
    vr.toast(`You are ${m.name}. Move your head and hands, walk with the stick.`);
  }
  /** Puts your eyes where a locked character's eyes are, however it's sitting, standing or lying. After that the view is yours. */
  function sitIn() {
    const e = be.me.eyeSpot(), lp = new THREE.Vector3().setFromMatrixPosition(headLocal), lyaw = new THREE.Euler().setFromRotationMatrix(headLocal, 'YXZ').y;
    rig.scale.setScalar(clamp(be.me.eye / (lp.y < 1.35 ? 1.6 : lp.y), 0.02, 60)); // sitting in a chair? then your arms still count as a grown person's
    rig.quaternion.setFromAxisAngle(UP, e.yaw - lyaw);
    rig.position.copy(e.p).sub(lp.multiplyScalar(rig.scale.x).applyQuaternion(rig.quaternion));
    if (be.behind) rig.position.sub(ahead());
    be.y = rig.position.y; walkV.set(0, 0, 0); turnV = riseV = 0;
    rig.updateMatrixWorld(true); eyes();
  }
  function setLock(on) {
    if (!be || !!be.lock === on) return;
    app.setPoseLock(be.m, on); be.free = [false, false]; be.lockIn = false;
    if (on) {
      const s = app.beSnapshot(be.m); be.lock = true; be.y = rig.position.y;
      be.me.lockTo(s, be.m.root.position, be.m.root.quaternion);
      vr.toast('Locked just like this. Your head is free. Double-click a trigger to free that arm.');
    } else {
      be.lock = false; be.me.unlock(new THREE.Euler().setFromQuaternion(headQ, 'YXZ').y);
      rig.position.y = be.floor; rig.updateMatrixWorld(true); eyes(); fitSize();
      vr.toast('Unlocked. Your whole body moves again.');
    }
  }
  /** Double-clicking a trigger lets that arm go, or sends it back to the pose. */
  function armClick(c) {
    const k = { left: 0, right: 1 }[c.userData.handed], now = performance.now(); if (k === undefined || !be.lock) return;
    const at = renderer.info.render.frame, last = be.click?.[k];
    const twice = !!last && (now - last.now < 450 || at - last.at <= 8); (be.click ||= [])[k] = twice ? null : { now, at }; // counted in pictures too: when a heavy scene runs slowly, two quick clicks come in far apart
    if (!twice) return;
    (be.free ||= [false, false])[k] = !be.free[k]; buzz(c, 0.8, 90);
    vr.toast(`${k ? 'Right' : 'Left'} arm ${be.free[k] ? 'is free. Double-click again to put it back' : 'is back in the pose'}`);
  }
  /** Makes your own eye height match the character's, whether you're standing or sitting. */
  function fitSize() {
    const h = Math.max(0.6, new THREE.Vector3().setFromMatrixPosition(headLocal).y), k = be.me.eye / h;
    const lp = new THREE.Vector3().setFromMatrixPosition(headLocal), at = headP.clone();
    rig.scale.setScalar(clamp(k, 0.02, 60));
    rig.position.copy(at).sub(lp.multiplyScalar(rig.scale.x).applyQuaternion(rig.quaternion)).setY(be.floor);
    rig.updateMatrixWorld(true); eyes();
  }
  function setBehind(on) {
    if (!be || !!be.behind === on) return;
    if (on) {
      const f = flatDir(headQ).multiplyScalar(BEHIND * be.me.size);
      rig.position.sub(f); be.behind = f.clone().applyQuaternion(rig.quaternion.clone().invert());
    } else { rig.position.add(ahead()); be.behind = null; }
    rig.updateMatrixWorld(true); eyes();
  }
  /** From behind, the character stands this far in front of you. */
  const ahead = () => (be?.behind ? be.behind.clone().applyQuaternion(rig.quaternion) : new THREE.Vector3());
  function leaveModel(watch = false) {
    if (!be) return;
    if (be.rec) stopRecord(false);
    const { m, me, was, wrote, kept, first } = be, back = me.at, k = be.size, behind = !!be.behind;
    be.gone = true; showHead(true); if (be.lock) rig.position.y = be.floor;
    if (app.people().includes(m)) app.beStop(m, was, !wrote && !kept && !be.lockIn); // a locked pose stays the pose you made
    be = null;
    // step back so you can see it
    const from = watch && first ? new THREE.Vector3(first[4], 0, first[6]) : back.p.clone();
    const dir = watch || behind ? null : flatDir(headQ).negate();
    rig.scale.setScalar(k); rig.updateMatrixWorld(true); eyes();
    if (dir || watch) {
      const f = new THREE.Vector3(0, 0, -1).applyAxisAngle(UP, watch && wrote ? wrote.yaw : back.yaw), away = watch ? f.multiplyScalar(3.6 * me.size) : dir.multiplyScalar(1.7 * me.size);
      const eye = from.clone().add(away), lyaw = new THREE.Euler().setFromRotationMatrix(headLocal, 'YXZ').y, lp = new THREE.Vector3().setFromMatrixPosition(headLocal);
      const see = from.clone().sub(eye).setY(0).normalize();
      rig.quaternion.setFromAxisAngle(UP, Math.atan2(-see.x, -see.z) - lyaw);
      const floorY = rig.position.y; rig.position.copy(eye).sub(lp.multiplyScalar(k).applyQuaternion(rig.quaternion)).setY(floorY);
    }
    rig.updateMatrixWorld(true); eyes(); walkV.set(0, 0, 0); turnV = riseV = 0; plan = null; shadowsDue = 3;
    if (!menuOpen) toggleMenu();
    if (watch) { openPage('Play'); app.play(); } else vr.toast(`Out of ${m.name}`);
  }
  const showHead = (on) => be?.me.head.scale.copy(on ? be.headScale || be.me.head.scale : (be.headScale ||= be.me.head.scale.clone(), new THREE.Vector3(1e-4, 1e-4, 1e-4)));
  /* recording: the character's pose is kept for every frame that goes by, at the project's own speed */
  const MAX_REC = 60; // seconds
  let voiceOn = app.recall('vrVoice', true); // record what you say along with your moves
  let recN = 0;
  function startRecord() {
    if (!be || be.rec) return;
    const all = app.recTogether() && app.recAll();
    if (be.wrote && be.wrote.from !== proj.current) app.showFrame(be.wrote.from);
    const r = (be.rec = { from: proj.current, poses: [], at: -3, said: 9, voice: voiceOn, wait: voiceOn, all: all ? `${++recN}-${Math.random()}` : null, lead: true });
    const go = () => { if (r.all && be?.rec === r) app.recSay({ t: 'rec', id: r.all, f: app.frameId(r.from) }); };
    if (!voiceOn) go();
    if (menuOpen) toggleMenu();
    if (voiceOn) app.micOpen().then(() => { if (be?.rec !== r) app.micClose(); }, (e) => { r.voice = false; if (be?.rec === r) vr.toast(`${app.micWhy(e)}. Recording your moves only.`); }).finally(() => { r.wait = false; go(); });
  }
  /* recording together: everyone inside a character records their own moves and voice, over the same frames */
  vr.recWith = (m, lag) => {
    if (!be || be.rec) return;
    const from = app.frameIndex(m.f); if (from < 0) return;
    if (from !== proj.current) app.showFrame(from);
    const r = (be.rec = { from, poses: [], at: -3 + lag, said: 9, voice: voiceOn, wait: false, all: m.id, lead: false });
    if (menuOpen) toggleMenu();
    if (voiceOn) app.micOpen().then(() => { if (be?.rec !== r) app.micClose(); else if (r.at >= 0) app.micMark(); }, () => { r.voice = false; });
  };
  vr.recAsked = () => { if (be?.rec?.lead && be.rec.all) stopRecord(); };
  vr.recOver = async (m) => {
    const r = be?.rec; if (!r || r.all !== m.id) return;
    const who = be; r.over = true; be.rec = null; app.hush();
    const take = r.voice && m.n ? app.micTake(m.n / app.fps()) : null; app.micClose();
    if (!m.n || !r.poses.length) { vr.toast('Nothing recorded'); return; }
    const poses = Array.from({ length: m.n }, (_, i) => r.poses[Math.min(i, r.poses.length - 1)]);
    for (let i = 0; i < 80 && m.all.some((id) => app.frameIndex(id) < 0); i++) await new Promise((ok) => setTimeout(ok, 100)); // the new frames are on their way
    const from = app.frameIndex(m.all[0]); if (be !== who || from < 0 || from + m.n > proj.frames.length) { vr.toast("Your take couldn't be placed. Try again."); return; }
    const last = be.wrote; be.wrote = { from, yaw: r.yaw ?? be.me.at.yaw }; be.first = poses[0][be.m.rig.length];
    be.wrote.take = app.beRecord(be.m, be.was, from, poses, last?.from === from ? { ...last.take, added: [] } : null, take);
    vr.toast(`Recorded ${take ? 'your moves and voice' : 'your moves'}, together`); openPage('Play'); if (!menuOpen) toggleMenu();
  };
  vr.recording = () => !!be?.rec; vr.inModel = () => !!be; vr.leaveModel = () => leaveModel(); vr.pressing = () => !!pressing; vr.trying = () => btnWas && [...ctrls].some((c) => c.userData.src?.gamepad?.buttons?.slice(0, 2).some((b) => b.pressed));
  vr.shadows = () => { shadowsDue = 3; };
  vr.friendAsks = () => { if (!vr.active || be?.rec) return; if (!menuOpen) toggleMenu(); openPage('Friends'); for (const c of ctrls) buzz(c, 0.8, 200); };
  /** Where you are, for your friends to see. */
  vr.me = () => {
    const by = be ? ahead() : new THREE.Vector3(), hands = [null, null];
    for (const c of ctrls) { const h = c.userData.handed; if (!c.userData.src || (h !== 'left' && h !== 'right')) continue; const p = new THREE.Vector3(), q = new THREE.Quaternion(); c.matrixWorld.decompose(p, q, new THREE.Vector3()); hands[h === 'left' ? 0 : 1] = { p, q }; }
    return { head: { p: headP.clone().add(by), q: headQ }, hands, k: rig.scale.x, m: be?.m || null, mouth: be ? app.mouthNow() : null };
  };
  function stopRecord(show = true) {
    const r = be?.rec; if (!r) return;
    if (r.all && !r.lead) { // everyone stops together, so ask whoever started it
      if (show && !r.asked) { r.asked = true; app.recSay({ t: 'recask' }); setTimeout(() => { if (be?.rec === r) { r.all = null; stopRecord(); } }, 2500); return; }
      if (show) return;
    }
    be.rec = null; app.hush();
    const take = r.voice && r.poses.length > 1 ? app.micTake(r.poses.length / app.fps()) : null; app.micClose();
    if (r.poses.length > 1) {
      const last = be.wrote; // recording again replaces the last take
      be.wrote = { from: r.from, yaw: r.yaw }; be.first = r.poses[0][be.m.rig.length];
      be.wrote.take = app.beRecord(be.m, be.was, r.from, r.poses, last?.from === r.from ? last.take : null, take);
      vr.toast(r.voice && !take ? "Recorded your moves, but I didn't hear a voice" : `Recorded ${take ? 'your moves and voice' : `${r.poses.length} frames`}. Here it is.`);
    } else vr.toast('Nothing recorded');
    if (r.all && r.lead) { const n = r.poses.length > 1 ? r.poses.length : 0; app.recSay({ t: 'recstop', id: r.all, n, all: Array.from({ length: n }, (_, i) => app.frameId(r.from + i)) }); }
    if (show) { openPage('Play'); if (!menuOpen) toggleMenu(); if (r.poses.length > 1 && !r.all) app.play(); } // you see it straight away
  }
  function recordTick(dt) {
    const r = be.rec; if (!r || r.wait) return;
    r.at += dt;
    if (r.at < 0) { const s = Math.ceil(-r.at); if (s !== r.said) { r.said = s; for (const c of ctrls) buzz(c, 0.5, 40); } return; }
    if (!r.poses.length) { for (const c of ctrls) buzz(c, 0.9, 140); r.yaw = be.me.at.yaw; if (r.voice) app.micMark(); else app.hear(r.from); } // without your voice, the lines that are already there play so you can act to them
    const want = Math.floor(r.at * app.fps()) + 1;
    if (r.poses.length < want) { const pose = app.beSnapshot(be.m); while (r.poses.length < want) r.poses.push(pose); app.showFrame(r.from + r.poses.length - 1); }
    if (r.at > MAX_REC + (r.all && !r.lead ? 6 : 0)) stopRecord();
  }
  /** Runs once per picture: your head and hands go in, the character's pose comes out. */
  function beTick(dt) {
    if (!be) return;
    if (!app.people().includes(be.m)) { be = null; app.micClose(); app.hush(); rig.scale.setScalar(1); return; } // it was deleted or hidden
    const by = ahead(), hands = [null, null];
    for (const c of ctrls) {
      const h = c.userData.handed; if (!c.userData.src || (h !== 'left' && h !== 'right')) continue;
      const p = new THREE.Vector3(), q = new THREE.Quaternion(); c.matrixWorld.decompose(p, q, new THREE.Vector3());
      p.add(new THREE.Vector3(0, -0.01, c.userData.src.hand ? 0.02 : 0.07).multiplyScalar(rig.scale.x).applyQuaternion(q)).add(by); // your wrist is a little behind the controller
      hands[h === 'left' ? 0 : 1] = { p, q };
    }
    if (be.lock) be.me.hold(dt, { q: headQ.clone() }, hands, be.free || [false, false]);
    else be.me.update(dt, { p: headP.clone().add(by), q: headQ.clone() }, hands);
    // started out sitting and stood up? then your size is measured again
    be.tallFor = !be.lock && headP.y - be.floor > be.me.eye * 1.1 ? be.tallFor + dt : 0;
    if (be.tallFor > 1.2) { be.tallFor = 0; fitSize(); }
    recordTick(dt);
    if (be) app.beTalk(be.m);
    if (frameNo % 2 === 0) shadowsDue = Math.max(1, shadowsDue);
  }

  /* a small sign in front of you while recording */
  const signC = document.createElement('canvas'); signC.width = 384; signC.height = 128;
  const signT = new THREE.CanvasTexture(signC); signT.colorSpace = THREE.SRGBColorSpace;
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.12), new THREE.MeshBasicMaterial({ map: signT, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false }));
  sign.renderOrder = 890; sign.visible = false; cam.add(sign); sign.position.set(0, 0.27, -1);
  let signKey = '';
  function drawSign() {
    const r = be?.rec; sign.visible = !!r; if (!r) return;
    const t = r.wait ? 'Allow mic' : r.at < 0 ? String(Math.ceil(-r.at)) : `REC ${Math.floor(r.at / 60)}:${String(Math.floor(r.at % 60)).padStart(2, '0')}`;
    if (t === signKey) return; signKey = t;
    const c = signC.getContext('2d'); c.clearRect(0, 0, 384, 128);
    c.fillStyle = 'rgba(4,18,31,0.72)'; c.beginPath(); c.roundRect(0, 0, 384, 128, 56); c.fill();
    c.font = `700 ${r.at < 0 && !r.wait ? 92 : 58}px Hind, "Segoe UI", sans-serif`; c.textBaseline = 'middle'; c.textAlign = 'center'; c.fillStyle = '#fff';
    if (r.at >= 0) { c.fillStyle = '#ff4d4d'; c.beginPath(); c.arc(56, 62, 20, 0, 7); c.fill(); c.fillStyle = '#fff'; }
    c.fillText(t, r.at < 0 ? 192 : 218, 70); signT.needsUpdate = true;
  }

  const lowest = () => (app.hoppedCam() ? -1e6 : 0); // a camera can sit lower than your head; you follow it down
  /** Hopping in puts you where the camera is, and from then on it goes where you go. */
  function rideCamera() {
    const c = app.hoppedCam();
    if (c !== hopCam) {
      if (hopCam && hopFrom) app.camMoved(hopCam, hopFrom.p, hopFrom.q);
      hopCam = c; hopFrom = null;
      if (c) {
        const v = app.shotView(); hopFrom = { p: v.p.clone(), q: v.q.clone() };
        standAtShot(); eyes();
        // it starts out exactly as it was, even if it's tipped a little. A steep one straightens up to your eyes.
        const e = new THREE.Euler().setFromQuaternion(v.q, 'YXZ'), h = new THREE.Euler().setFromQuaternion(headQ, 'YXZ');
        hopRel = Math.abs(e.x - h.x) < 0.45 ? eyeM().invert().multiply(new THREE.Matrix4().compose(v.p, v.q, new THREE.Vector3(1, 1, 1))) : new THREE.Matrix4();
        plan = null; skyStamp = '';
      }
    }
    if (!c || app.playing()) return;
    eyes();
    const p = new THREE.Vector3(), q = new THREE.Quaternion();
    eyeM().multiply(hopRel).decompose(p, q, new THREE.Vector3());
    app.aimCamera(p, q);
  }
  const eyeM = () => new THREE.Matrix4().compose(headP, headQ, new THREE.Vector3(1, 1, 1));
  function eyes() { headM.multiplyMatrices(rig.matrixWorld, headLocal).decompose(headP, headQ, new THREE.Vector3()); }

  /* ---------- menu */
  const mc = document.createElement('canvas'); mc.width = MW; mc.height = MH;
  const g = mc.getContext('2d');
  const mtex = new THREE.CanvasTexture(mc); mtex.colorSpace = THREE.SRGBColorSpace; mtex.anisotropy = 4;
  const menu = new THREE.Mesh(new THREE.PlaneGeometry(MENU_W, MENU_W * MH / MW), new THREE.MeshBasicMaterial({ map: mtex, transparent: true, toneMapped: false, fog: false }));
  menu.renderOrder = 900;
  const dot = new THREE.Mesh(new THREE.CircleGeometry(0.005, 20), new THREE.MeshBasicMaterial({ color: '#0a6fc2', depthTest: false, transparent: true, toneMapped: false, fog: false }));
  dot.renderOrder = 960;
  menu.add(dot);
  let hits = [], hover = null, menuKey = '', menuOpen = true, page = 'quick', shadowsDue = 0;
  const hues = new Map(); // remembers the hue of each color box while its color is gray or black

  const font = (px, w = 600) => { g.font = `${w} ${px}px Hind, "Segoe UI", Roboto, sans-serif`; };
  function rr(x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); }
  function gel(id, x, y, w, h, label, fn, { on = false, kind = '', off = false, px = 32, noHit = false } = {}) {
    const hot = hover === id && !off;
    const grd = g.createLinearGradient(0, y, 0, y + h);
    const cols = kind === 'lime' ? ['#f4ffe0', '#bff07f', '#83d63c', '#b2f075'] : on ? ['#bfe8ff', '#4db8f5', '#148bdc', '#5fd0ff'] : ['#ffffff', '#eef8ff', '#cfe9fa', '#eaf7ff'];
    [0, 0.48, 0.52, 1].forEach((s, i) => grd.addColorStop(s, cols[i]));
    g.globalAlpha = off ? 0.4 : 1;
    rr(x, y, w, h, Math.min(h / 2, 34)); g.fillStyle = grd; g.fill();
    g.lineWidth = hot ? 6 : 2; g.strokeStyle = hot ? '#0a6fc2' : 'rgba(50,130,190,0.65)'; g.stroke();
    font(px); g.fillStyle = on ? '#ffffff' : kind === 'lime' ? '#123d07' : '#0a3d66'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(label, x + w / 2, y + h / 2 + 2, w - 20);
    g.globalAlpha = 1;
    if (!off && !noHit) hits.push({ id, x, y, w, h, fn });
  }
  function row(y, h, items) {
    const gap = 12, total = items.reduce((a, i) => a + (i.w || 1), 0), room = MW - 80 - gap * (items.length - 1);
    let x = 40;
    for (const i of items) { const w = room * (i.w || 1) / total; gel(i.id, x, y, w, h, i.label, i.fn, i); x += w + gap; }
  }
  function bar(id, y, label, val, text, set) {
    font(30); g.fillStyle = '#0a3d66'; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(label, 44, y + 22);
    const x = 190, w = 640;
    rr(x, y + 12, w, 20, 10); g.fillStyle = 'rgba(10,80,140,0.22)'; g.fill();
    rr(x, y + 12, Math.max(20, w * val), 20, 10); g.fillStyle = '#1d9be6'; g.fill();
    g.beginPath(); g.arc(x + w * val, y + 22, hover === id ? 24 : 20, 0, 7); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 4; g.strokeStyle = '#0a6fc2'; g.stroke();
    g.fillStyle = '#0a3d66'; g.textAlign = 'right'; g.fillText(text, 980, y + 22);
    hits.push({ id, x: x - 20, y: y - 6, w: w + 40, h: 56, drag: true, fn: (mx) => set(clamp((mx - x) / w, 0, 1)) });
  }
  const hexOf = (h, s, v) => {
    const f = (n) => { const k = (n + h / 60) % 6; return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255).toString(16).padStart(2, '0'); };
    return '#' + f(5) + f(3) + f(1);
  };
  function hsvOf(id, hex) {
    let c = hues.get(id);
    if (c?.hex === hex) return c;
    const n = parseInt(hex.slice(1), 16) || 0, r = (n >> 16 & 255) / 255, gg = (n >> 8 & 255) / 255, b = (n & 255) / 255;
    const v = Math.max(r, gg, b), d = v - Math.min(r, gg, b);
    let h = c?.h || 0;
    if (d > 0) h = 60 * (v === r ? ((gg - b) / d + 6) % 6 : v === gg ? (b - r) / d + 2 : (r - gg) / d + 4);
    c = { h, s: v ? d / v : 0, v, hex };
    hues.set(id, c);
    return c;
  }
  /** Shade box plus rainbow strip. set(hex, done) */
  function colorBox(id, bx, by, w, bh, hex, set, top, bottom) {
    const c = hsvOf(id, hex), hw = 48, bw = w - hw - 20, hx = bx + bw + 20;
    const change = (p) => { const d = { ...hsvOf(id, hues.get(id).hex), ...p }; d.hex = hexOf(d.h, d.s, d.v); hues.set(id, d); set(d.hex, false); };
    const up = () => set(hues.get(id).hex, true);
    g.save(); rr(bx, by, bw, bh, 22); g.clip();
    g.fillStyle = hexOf(c.h, 1, 1); g.fillRect(bx, by, bw, bh);
    let gr = g.createLinearGradient(bx, 0, bx + bw, 0); gr.addColorStop(0, '#fff'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(bx, by, bw, bh);
    gr = g.createLinearGradient(0, by, 0, by + bh); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, '#000'); g.fillStyle = gr; g.fillRect(bx, by, bw, bh);
    g.restore();
    g.beginPath(); g.arc(bx + c.s * bw, by + (1 - c.v) * bh, 16, 0, 7); g.lineWidth = 7; g.strokeStyle = '#fff'; g.stroke(); g.lineWidth = 2; g.strokeStyle = '#000'; g.stroke();
    gr = g.createLinearGradient(0, by, 0, by + bh); for (let i = 0; i <= 6; i++) gr.addColorStop(i / 6, `hsl(${i * 60} 100% 50%)`);
    rr(hx, by, hw, bh, 20); g.fillStyle = gr; g.fill();
    rr(hx - 5, by + (c.h / 360) * bh - 8, hw + 10, 16, 8); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 3; g.strokeStyle = '#0a3d66'; g.stroke();
    const y0 = Math.max(top, by), hh = Math.min(bottom, by + bh) - y0;
    if (hh < 12) return;
    hits.push({ id: id + 'sv', x: bx, y: y0, w: bw, h: hh, drag: true, up, fn: (x, y) => change({ s: clamp((x - bx) / bw, 0, 1), v: clamp(1 - (y - by) / bh, 0, 1) }) });
    hits.push({ id: id + 'hue', x: hx - 6, y: y0, w: hw + 12, h: hh, drag: true, up, fn: (x, y) => { const k = hues.get(id); change({ h: clamp((y - by) / bh, 0, 0.999) * 360, ...(k.s < 0.05 || k.v < 0.15 ? { s: 0.8, v: 0.95 } : {}) }); } });
  }
  const panel = createPanel({ g, font, rr, gel, colorBox, addHit: (h) => hits.push(h), hover: () => hover });
  const PAGES = [['quick', 'Draw'], ['Brush', 'Brush'], ['Layers', 'Layers'], ['Scene', '3D scene'], ['Time', 'Timeline'], ['Play', 'Playback'], ['Files', 'Files'], ['Friends', 'Friends']];
  function openPage(p) { page = p; app.openPage(p); if (p === 'quick' || p === 'Play') panel.hide(); if (p === 'Play') { screenAt = -1; takesPage = 0; view = null; } }
  function toggleMenu() { menuOpen = !menuOpen; menu.userData.set = false; menuKey = ''; if (pressing) liftPress(); }
  // picking a color while holding the eraser means "I want to paint again"
  function useInk() { if (app.tool() === 'eraser') app.setTool('brush'); }
  const sizeToBar = (s) => Math.sqrt((s - 1) / 199), barToSize = (v) => Math.round(1 + v * v * 199);
  const activeLayer = () => proj.layers.find((l) => l.id === proj.activeLayer);

  /* ---------- the Playback page: what you filmed, playing right on the menu */
  const SCREEN = { x: 40, y: 184, w: 944, h: 531 }, PER = 4;
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({ // the picture already has its final colors
    uniforms: { map: { value: null } }, transparent: true, toneMapped: false,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main() { vec3 c = texture2D(map, vUv).rgb; gl_FragColor = vec4(mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, vec3(lessThanEqual(c, vec3(0.04045)))), 1.0);\n#include <colorspace_fragment>\n}',
  }));
  screen.renderOrder = 905; screen.visible = false; menu.add(screen);
  let screenAt = -1, screenT = 0, takesPage = 0, takesWere = [], takesT = 0, voiceList = false, view = null; // view: 'shot' or 'face', null: whichever shows them
  const facing = () => (view ? view === 'face' : app.faceSeen() === false);
  function takesNow() { const t = performance.now(); if (t - takesT > 300) { takesT = t; takesWere = app.takes().reverse(); } return takesWere.map((x) => [x.n, x.on, x.who, x.secs, x.frame]); }
  const showing = () => menuOpen && page === 'Play' && !app.dialog();
  function screenBox() { const a = proj.W / proj.H, w = Math.min(SCREEN.w, SCREEN.h * a), h = w / a; return { x: SCREEN.x + (SCREEN.w - w) / 2, y: SCREEN.y + (SCREEN.h - h) / 2, w, h }; }
  /** Paints the picture on the screen: once for every frame, and now and then while it's paused. */
  function paintScreen(time) {
    if (!showing() || (proj.current === screenAt && time - screenT < (app.playing() ? 1e9 : 600))) return;
    screenAt = proj.current; screenT = time;
    screen.material.uniforms.map.value = app.playerPicture(facing());
  }
  const clock = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
  const edited = (cut = 0) => { screenAt = -1; takesT = 0; shadowsDue = 3; if (be) { be.kept = true; if (be.wrote) be.wrote.from = Math.max(0, be.wrote.from - cut); } }; // hopping out leaves the timeline alone
  function drawPlayer() {
    const n = proj.frames.length, i = proj.current, on = app.playing(), rec = !!be?.rec, b = screenBox();
    g.fillStyle = '#06131f'; rr(SCREEN.x - 6, SCREEN.y - 6, SCREEN.w + 12, SCREEN.h + 12, 18); g.fill();
    screen.scale.set(b.w / MW * MENU_W, b.h / MW * MENU_W, 1); screen.position.set(((b.x + b.w / 2) / MW - 0.5) * MENU_W, (MH / 2 - b.y - b.h / 2) / MW * MENU_W, 0.0006);
    hits.push({ id: 'pv-screen', ...b, fn: app.togglePlay });
    bar('pv-bar', 742, clock(i / app.fps()), n > 1 ? i / (n - 1) : 0, clock(n / app.fps()), (v) => { app.seek(Math.round(v * (n - 1))); });
    row(812, 96, [{ id: 'pv-first', label: 'Start', off: rec, fn: () => app.seek(0) }, { id: 'pv-prev', label: '◀', w: 0.7, off: rec, fn: () => app.step(-1) }, { id: 'play', label: on ? 'Pause' : 'Play', kind: 'lime', w: 1.6, off: rec || n < 2, px: 38, fn: app.togglePlay },
      { id: 'pv-next', label: '▶', w: 0.7, off: rec, fn: () => app.step(1) }, { id: 'pv-loop', label: app.loop() ? 'Loop: on' : 'Loop: off', w: 1.1, on: app.loop(), fn: app.toggleLoop }]);
    row(924, 80, [{ id: 'pv-cutA', label: 'Cut before here', off: rec || i === 0, fn: () => edited(app.cutHere(true)) }, { id: 'pv-cutB', label: 'Cut after here', off: rec || i === n - 1, fn: () => { app.cutHere(false); edited(); } },
      { id: 'pv-undo', label: 'Undo', w: 0.6, off: rec || !app.undoState()[0], fn: () => { if (on) app.togglePlay(); app.undo(); edited(); } }]);
    const known = app.faceSeen() !== null, f = facing();
    const more = [...(be ? [rec ? { id: 'be-rec', label: '■ Stop recording', kind: 'lime', w: 1.3, fn: () => stopRecord() } : { id: 'be-rec', label: '● Record again', kind: 'lime', w: 1.3, fn: () => { if (on) app.togglePlay(); startRecord(); } }, { id: 'pv-out', label: 'Hop out', w: 0.8, off: rec, fn: () => leaveModel() }] : []),
      ...(known ? [{ id: 'pv-view', label: f ? 'View: front' : 'View: my camera', w: 1.3, fn: () => { view = f ? 'shot' : 'face'; screenAt = -1; } }] : []), ...(known && f ? [{ id: 'pv-film', label: 'Film it like this', w: 1.4, off: rec, fn: () => { app.filmFace(); view = 'shot'; edited(); } }] : [])];
    if (more.length) row(1018, 80, more.map((x) => ({ px: 29, ...x })));
    const all = takesWere, pages = Math.max(1, Math.ceil(all.length / PER)); takesPage = Math.min(takesPage, pages - 1);
    const who = app.talker(), canVoice = !!who && app.voices().length > 0; if (!canVoice) voiceList = false;
    if (canVoice) { gel('pv-takes', 40, 1106, 170, 58, 'Takes', () => { voiceList = false; }, { on: !voiceList, px: 30 }); gel('pv-voices', 222, 1106, 170, 58, 'Voices', () => { voiceList = true; }, { on: voiceList, px: 30 }); }
    else { font(34, 700); g.fillStyle = '#0a4d86'; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText('Takes', 44, 1134); }
    if (voiceList) {
      const as = app.voiceAs(who), list = [{ id: null, name: 'My own' }, ...app.voices()], w = (944 - 36) / 4;
      font(27, 600); g.fillStyle = '#0a4d86'; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(app.changerText() || `Who ${who.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 16)} sounds like`, 410, 1136, 574);
      list.slice(0, 16).forEach((v, i) => gel(`vc-${v.id}`, 40 + (i % 4) * (w + 12), 1176 + Math.floor(i / 4) * 84, w, 72, v.name, () => app.setVoice(who, v.id), { on: as === v.id, off: rec, px: 28 }));
      return;
    }
    if (!all.length) { font(29, 500); g.textAlign = 'left'; g.fillStyle = '#0a4d86'; g.fillText('Every recording you make shows up here,', 44, 1190); g.fillText('so you can pick the best one.', 44, 1230); }
    if (pages > 1) { gel('pv-tl', 750, 1106, 70, 56, '◀', () => { takesPage = Math.max(0, takesPage - 1); }, { off: !takesPage }); font(28); g.fillStyle = '#0a4d86'; g.textAlign = 'center'; g.fillText(`${takesPage + 1} / ${pages}`, 867, 1134); gel('pv-tr', 914, 1106, 70, 56, '▶', () => { takesPage = Math.min(pages - 1, takesPage + 1); }, { off: takesPage === pages - 1 }); }
    all.slice(takesPage * PER, takesPage * PER + PER).forEach((x, k) => {
      const y = 1172 + k * 84;
      gel(`take-${x.n}`, 40, y, 760, 72, `${x.on ? '✓ ' : ''}Take ${x.n}  ·  ${x.who.slice(0, 16)}  ·  ${x.secs.toFixed(1)} s${x.voice ? '  ·  voice' : ''}`, async () => { if (rec) return; if (x.on) { app.seek(Math.max(0, x.frame - 1)); app.play(); return; } await app.useTake(x.t); edited(); if (be?.wrote && be.m.id === x.t.m) be.wrote.from = proj.current; app.play(); }, { on: x.on, off: rec, px: 30 });
      gel(`taked-${x.n}`, 814, y, 170, 72, 'Delete', async () => { await app.deleteTake(x.t); edited(); }, { off: rec, px: 29 });
    });
  }

  function drawMenu() {
    const dialog = app.dialog();
    if (dialog) panel.show('dialog', [dialog]); else if (page !== 'quick' && page !== 'Play') panel.show(page, app.pageEls(page));
    const l = activeLayer(), t = app.tool(), msg = performance.now() < noteUntil ? note : '';
    const key = JSON.stringify([page === 'Play' && [voiceList, view, app.faceSeen(), app.changerText(), app.talker()?.id, app.voiceAs(app.talker()), app.voices().length, app.loop(), voiceOn, !!be, app.fps(), takesPage, takesNow()], t, brush.color, app.size(), app.opacity(), proj.current, proj.frames.length, app.playing(), app.undoState(), l?.id, l?.name, l?.visible, proj.layers.length, app.onion(), whitePaper, drawOn, app.picked(), app.gizmo.mode, app.canColor(), app.canTalk(), voiceOn, app.friendsInfo(), app.recAll(), !!be?.lock, app.poseLocked(), !!app.rig(), boneMode, be?.m.name, !!be?.behind, !!be?.rec, !!be?.wrote, app.people().length, hand, smoothTurn, app.camLabel(), Math.abs(rig.scale.x - 1) < 0.02, hover, msg, page, !!dialog, dialog || page !== 'quick' ? panel.stamp() : '']);
    if (key === menuKey) return;
    menuKey = key; hits = [];
    g.clearRect(0, 0, MW, MH);
    const bg = g.createLinearGradient(0, 0, 0, MH);
    bg.addColorStop(0, 'rgba(240,250,255,0.97)'); bg.addColorStop(0.5, 'rgba(196,230,250,0.97)'); bg.addColorStop(1, 'rgba(222,247,214,0.97)');
    rr(4, 4, MW - 8, MH - 8, 46); g.fillStyle = bg; g.fill(); g.lineWidth = 5; g.strokeStyle = '#ffffff'; g.stroke();
    font(42, 700); g.fillStyle = '#0a4d86'; g.textAlign = 'left'; g.textBaseline = 'middle'; { const fr = app.friendsInfo(); g.fillText(fr.on ? `Code ${fr.code}  ·  ${fr.count === 1 ? 'just you' : fr.count + ' people'}` : 'HEEMB4by VR', 44, 52); }
    font(34); g.textAlign = 'right'; g.fillText(`Frame ${proj.current + 1} / ${proj.frames.length}`, 980, 52);

    if (!dialog) row(92, 72, PAGES.map(([id, label]) => ({ id: 'pg-' + id, label: id === 'Friends' && app.friendsInfo().asks ? 'Friends !' : label, kind: id === 'Friends' && app.friendsInfo().asks ? 'lime' : '', px: 29, on: page === id, w: label.length > 6 ? 1.25 : 1, fn: () => openPage(id) })));
    if (!dialog && page === 'Play') { drawPlayer(); font(29, 700); g.fillStyle = '#0a4d86'; g.textAlign = 'center'; if (msg) g.fillText(msg, MW / 2, MH - 38, MW - 80); mtex.needsUpdate = true; return; }
    if (dialog || page !== 'quick') { panel.draw(dialog ? 100 : 178, MH - 74); font(29, 700); g.fillStyle = '#0a4d86'; g.textAlign = 'center'; if (msg) g.fillText(msg, MW / 2, MH - 38, MW - 80); mtex.needsUpdate = true; return; }
    row(178, 78, [['camera', 'Select'], ['brush', 'Brush'], ['pencil', 'Pencil'], ['marker', 'Marker'], ['airbrush', 'Air'], ['eraser', 'Eraser'], ['fill', 'Fill'], ['picker', 'Pick']]
      .map(([id, label]) => ({ id: 't-' + id, label, px: 28, on: t === id, fn: () => { app.setTool(id); if (id === 'camera') vr.toast('Point at anything in the scene and pull the trigger to pick it'); if (id === 'picker') vr.toast('Point at a color in the scene and pull the trigger'); } })));

    // color: shade box, rainbow strip, quick colors
    const bx = 40, by = 274, bh = 250;
    colorBox('', bx, by, 498, bh, brush.color, (c) => { app.setColor(c); useInk(); }, 0, MH);
    app.PALETTE.forEach((c, i) => {
      const x = 562 + (i % 4) * 106, y = by + Math.floor(i / 4) * 86, id = 'c' + i;
      rr(x, y, 94, 74, 20); g.fillStyle = c; g.fill();
      g.lineWidth = brush.color === c || hover === id ? 7 : 3; g.strokeStyle = brush.color === c ? '#0a6fc2' : hover === id ? '#39b6ff' : 'rgba(255,255,255,0.95)'; g.stroke();
      hits.push({ id, x, y, w: 94, h: 74, fn: () => { app.setColor(c); useInk(); } });
    });

    bar('size', 544, 'Size', sizeToBar(app.size()), `${app.size()} px`, (v) => app.setSize(barToSize(v)));
    bar('opac', 602, 'Opacity', app.opacity(), `${Math.round(app.opacity() * 100)}%`, (v) => app.setOpacity(Math.max(0.05, Math.round(v * 100) / 100)));

    const [canUndo, canRedo] = app.undoState();
    row(670, 84, [
      { id: 'undo', label: 'Undo', off: !canUndo, fn: app.undo }, { id: 'redo', label: 'Redo', off: !canRedo, fn: app.redo },
      { id: 'clear', label: 'Clear drawing', w: 1.4, fn: app.clear }, { id: 'onion', label: 'Onion skin', w: 1.4, on: app.onion(), fn: app.toggleOnion },
    ]);
    row(770, 92, [
      { id: 'prev', label: '◀', w: 0.7, fn: () => app.step(-1) }, { id: 'play', label: app.playing() ? 'Pause' : 'Play', kind: 'lime', w: 1.2, fn: app.togglePlay }, { id: 'next', label: '▶', w: 0.7, fn: () => app.step(1) },
      { id: 'add', label: '+ Frame', w: 1.2, kind: 'lime', fn: () => { if (app.playing()) app.togglePlay(); app.addFrame(); } }, { id: 'dup', label: 'Copy frame', w: 1.4, fn: () => { if (app.playing()) app.togglePlay(); app.dupFrame(); } },
    ]);
    const li = proj.layers.indexOf(l), pick = (d) => () => app.pickLayer(proj.layers[(li + d + proj.layers.length) % proj.layers.length]);
    row(878, 84, [
      { id: 'lp', label: '◀', w: 0.6, off: proj.layers.length < 2, fn: pick(-1) }, { id: 'ln', label: l ? l.name : 'No layer', w: 2.2, fn: pick(1) }, { id: 'lnx', label: '▶', w: 0.6, off: proj.layers.length < 2, fn: pick(1) },
      { id: 'lv', label: l?.visible ? 'Showing' : 'Hidden', w: 1.2, on: !!l?.visible, fn: () => app.toggleLayer(l) }, { id: 'la', label: '+ Layer', w: 1.2, fn: app.addLayer },
    ]);
    const onto = (id, label, w) => ({ id: 'on-' + id, label, w, on: drawOn === id, fn: () => { drawOn = id; app.store('vrDraw', id); plan = null; } });
    const got = app.picked(), giz = app.gizmo, cams = app.camLabel();
    if (be) {
      row(978, 84, [be.rec ? { id: 'be-rec', label: '■ Stop recording', kind: 'lime', w: 1.6, fn: () => stopRecord() } : { id: 'be-rec', label: '● Record', kind: 'lime', w: 1.6, fn: startRecord },
        ...(app.recTogether() ? [{ id: 'be-all', label: app.recAll() ? 'Records: everyone' : 'Records: just me', px: 28, w: 1.6, on: app.recAll(), off: !!be.rec, fn: () => app.setRecAll(!app.recAll()) }] : []),
        { id: 'be-watch', label: 'Watch it', w: 1.1, off: !be.wrote || !!be.rec, fn: () => leaveModel(true) }, { id: 'be-keep', label: 'Save this pose', w: 1.4, off: !!be.rec, fn: () => { app.beKeep(be.m, be.was); be.kept = true; vr.toast(`Pose saved on frame ${proj.current + 1}`); } }]);
      row(1078, 84, [{ id: 'be-eyes', label: 'My eyes', on: !be.behind, fn: () => setBehind(false) }, { id: 'be-behind', label: 'From behind', w: 1.2, on: !!be.behind, fn: () => setBehind(true) }, { id: 'be-lock', label: be.lock ? 'Pose locked' : 'Lock pose', w: 1.2, on: !!be.lock, off: !!be.rec, fn: () => setLock(!be.lock) }, { id: 'be-voice', label: voiceOn ? 'My voice: on' : 'My voice: off', w: 1.3, on: voiceOn, off: !!be.rec, fn: () => { voiceOn = !voiceOn; app.store('vrVoice', voiceOn); vr.toast(voiceOn ? 'Your voice gets recorded with your moves' : 'Only your moves get recorded. Lines that are already there play along.'); } }, { id: 'be-fit', label: 'Fix my height', w: 1.3, fn: () => { be.lock ? sitIn() : fitSize(); vr.toast('Your height matches again'); } }]);
    } else if (t === 'camera') {
      const mode = (m, label, off) => ({ id: 'g-' + m, label, on: !!got && giz.mode === m, off: !got || off, fn: () => app.setMode(m) });
      row(978, 84, [mode('translate', 'Move'), mode('rotate', 'Turn'), mode('scale', 'Size', !got?.resize), { id: 'g-less', label: 'Smaller', off: !got?.resize, fn: () => app.scalePicked(1 / 1.15) }, { id: 'g-more', label: 'Bigger', off: !got?.resize, fn: () => app.scalePicked(1.15) }, { id: 'g-color', label: 'Color', kind: 'lime', off: !app.canColor(), fn: () => { openPage('Scene'); panel.jump('Model color'); } }, { id: 'g-voice', label: 'Voice', kind: 'lime', off: !app.canTalk(), fn: () => { openPage('Scene'); panel.jump('Voice'); } }]);
      const bone = (id, label) => ({ id: 'b-' + id, label, px: 29, w: 1.15, on: boneMode === id, fn: () => { boneMode = id; app.store('vrBones', id); vr.toast({ pull: 'Pull a hand or foot and the limb follows', turn: 'Grab a dot and turn your hand', move: 'Grab a dot and slide that bone' }[id]); } });
      row(1078, 84, app.rig() ? [bone('pull', 'Pull limb'), bone('turn', 'Turn bone'), bone('move', 'Move bone'), { id: 'b-reset', label: 'Reset pose', px: 29, w: 1.15, fn: () => { app.resetPose(); shadowsDue = 3; } }, { id: 'b-lock', label: app.poseLocked() ? 'Locked' : 'Lock pose', px: 29, w: 1.1, kind: 'lime', on: app.poseLocked(), fn: () => { const on = !app.poseLocked(); app.setPoseLock(null, on); vr.toast(on ? 'Pose locked. When you hop in, the body stays like this.' : 'Pose unlocked'); } }, { id: 'g-all', label: 'More', px: 29, w: 0.8, fn: () => openPage(got.page) }, { id: 'g-done', label: 'Done', px: 29, w: 0.8, fn: () => app.unpick() }] : got ? [{ id: 'g-left', label: '⟲ 15°', fn: () => app.spinPicked(15) }, { id: 'g-right', label: '⟳ 15°', fn: () => app.spinPicked(-15) },
        ...(got.cam ? [{ id: 'g-hop', label: 'Hop in', kind: 'lime', w: 1.2, fn: () => hopInto(got.cam) }] : []),
        { id: 'g-all', label: `More for ${got.name}`, w: 2, fn: () => openPage(got.page) }, { id: 'g-done', label: 'Done', fn: () => app.unpick() }] : [{ id: 'g-none', label: 'Point at something and pull the trigger to pick it', off: true }]);
    } else { row(978, 84, [onto('world', 'Draw in the scene', 1.5), onto('surface', 'Flat on surfaces', 1.4), onto('board', 'On a board', 1)]);
    row(1078, 84, drawOn !== 'board' ? [{ id: 'here', label: 'Bring drawing to me', w: 1.5, fn: boardHere }, { id: 'fit', label: 'Fit drawing to shot', w: 1.5, fn: boardToShot }, { id: 'sizeit', label: 'Move / size it', w: 1.2, fn: () => { const s = sheet(); s ? app.pickSheet(s) : vr.toast('Nothing drawn on this layer yet'); } }] : [
      { id: 'here', label: 'Bring board to me', w: 1.5, fn: boardHere }, { id: 'fit', label: 'Fit board to shot', w: 1.5, fn: boardToShot }, { id: 'paper', label: 'White paper', w: 1.1, on: whitePaper, fn: () => { whitePaper = !whitePaper; app.store('vrPaper', whitePaper); } },
    ]); }
    row(1178, 84, [
      { id: 'film', label: cams.films ? 'This camera is filming' : cams.inside ? 'Film this shot from here' : 'Film from my eyes', on: !!cams.films, w: 1.5, fn: filmHere }, { id: 'small', label: 'Smaller me', off: !!be, fn: () => resize(1 / 1.5) }, { id: 'big', label: 'Bigger me', off: !!be, fn: () => resize(1.5) }, { id: 'norm', label: 'Normal', w: 0.8, off: !!be, on: !be && Math.abs(rig.scale.x - 1) < 0.02, fn: () => resize(1 / rig.scale.x) },
    ]);
    row(1278, 84, [
      { id: 'hop', label: cams.inside ? `Hop out of ${cams.name}` : 'Hop in camera', w: 1.4, px: 30, off: !!be, on: cams.inside, fn: () => (cams.inside ? app.hopOut() : hopInto(null)) },
      { id: 'hopnext', label: cams.count > 1 ? 'Next camera' : cams.count ? '1 camera' : 'No cameras', w: 1.1, px: 30, off: cams.count < 2 || !!be, fn: () => hopInto(app.nextCam()) },
      { id: 'newcam', label: '+ Camera here', w: 1.2, px: 30, fn: () => app.addCam(headP, headQ) },
      { id: 'bemodel', label: be ? 'Hop out of model' : 'Hop in model', w: 1.5, px: 30, kind: 'lime', off: !be && !app.people().length, on: !!be, fn: () => (be ? leaveModel() : beModel(null)) },
    ]);
    row(1378, 84, [
      { id: 'swap', label: `Drawing hand: ${hand}`, w: 1.5, fn: () => { hand = hand === 'right' ? 'left' : 'right'; app.store('vrHand', hand); } }, { id: 'turn', label: smoothTurn ? 'Turning: smooth' : 'Turning: steps', w: 1.4, fn: () => { smoothTurn = !smoothTurn; app.store('vrTurn', smoothTurn ? 'smooth' : 'steps'); } }, { id: 'exit', label: 'Exit VR', w: 0.9, fn: exit },
    ]);
    font(29, msg ? 700 : 500); g.fillStyle = '#0a4d86'; g.textAlign = 'center';
    if (msg) g.fillText(msg, MW / 2, 1512, MW - 80);
    else if (be) { g.fillText('Your head and hands move the character. Walking stick: walk', MW / 2, 1494, MW - 80); g.fillText('A: record / stop   ·   Hop out when you want to draw or pose by hand', MW / 2, 1534, MW - 80); }
    else { g.fillText('Trigger: draw   ·   Grip: grab your drawing or the world, both grips: size and turn it', MW / 2, 1494, MW - 80); g.fillText('Sticks: walk, turn, up / down   ·   A undo   ·   X / Y frames   ·   ☰ hide this', MW / 2, 1534, MW - 80); }
    mtex.needsUpdate = true;
  }

  /* ---------- board position */
  // the drawing being used: on the board it's the layer's drawing, in the scene it's the one you last pointed at
  let lastSheet = null;
  function sheet() {
    if (drawOn === 'board' || app.isLocked(proj.activeLayer)) return app.sheetOn(proj.activeLayer);
    return app.sheetsOn(proj.current, proj.activeLayer).includes(lastSheet) ? lastSheet : app.sheetOn(proj.activeLayer);
  }
  function boardMatrix() {
    const s = sheet();
    if (!s) return app.isLocked(proj.activeLayer) ? app.shotMatrix(app.lockDist) : boardM;
    const m = app.sheetMatrix(s);
    if (!app.isLocked(s.layerId)) boardM.copy(m); // an empty next frame keeps the board in the same place
    return m;
  }
  function setBoard(m, s = sheet()) {
    boardM.copy(m);
    if (s) app.setSheetMatrix(s, m);
  }
  function moveBoardTo(m) {
    if (app.isLocked(proj.activeLayer)) { vr.toast('This layer is locked to the camera'); return; }
    const s = sheet(), was = s?.xf || null;
    if (!s && drawOn !== 'board') { vr.toast('Nothing drawn on this layer yet'); return; }
    setBoard(m, s);
    if (s) app.undoableMove(s, was);
  }
  function boardHere() {
    const k = rig.scale.x, e = new THREE.Euler().setFromQuaternion(headQ, 'YXZ');
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, e.y, 0));
    const p = headP.clone().add(new THREE.Vector3(0, -0.08, -1.25).multiplyScalar(k).applyQuaternion(q));
    const hgt = 0.95 * k;
    moveBoardTo(new THREE.Matrix4().compose(p, q, new THREE.Vector3(hgt * proj.W / proj.H, hgt, 1)));
  }
  function boardToShot() { moveBoardTo(app.shotMatrix(1.6 * rig.scale.x)); }
  function filmHere() {
    if (app.hoppedCam()) { const v = app.shotView(); app.filmFrom(v.p.clone(), v.q.clone()); return; }
    app.filmFrom(headP, headQ);
  }
  function resize(k) {
    const s = clamp(rig.scale.x * k, 0.1, 30); k = s / rig.scale.x;
    // grow or shrink around the spot on the floor under your head
    const foot = new THREE.Vector3(headP.x, rig.position.y, headP.z);
    rig.position.sub(foot).multiplyScalar(k).add(foot);
    rig.scale.setScalar(s); rig.updateMatrixWorld(true);
    vr.toast(sizeText());
  }
  function sizeText() { const s = rig.scale.x; return Math.abs(s - 1) < 0.02 ? 'You are normal size' : `You are ${s >= 1 ? +s.toFixed(1) + '× normal size' : Math.round(s * 100) + '% of normal size'}`; }

  /* ---------- pointing */
  const _inv = new THREE.Matrix4(), _o = new THREE.Vector3(), _d = new THREE.Vector3();
  /** Where a controller's ray meets a flat thing, in that thing's own units. */
  function aim(c, m) {
    _inv.copy(m).invert();
    _o.setFromMatrixPosition(c.matrixWorld);
    _d.set(0, 0, -1).transformDirection(c.matrixWorld);
    const o = _o.clone().applyMatrix4(_inv), far = _o.clone().add(_d).applyMatrix4(_inv).sub(o);
    if (Math.abs(far.z) < 1e-7) return null;
    const t = -o.z / far.z;
    return t > 0 ? { x: o.x + far.x * t, y: o.y + far.y * t, dist: t } : null;
  }
  function aimMenu(c) {
    const h = menuOpen && menu.visible && aim(c, menu.matrixWorld);
    if (!h) return null;
    const mh = MENU_W * MH / MW, x = (h.x / MENU_W + 0.5) * MW, y = (0.5 - h.y / mh) * MH;
    return { ...h, x, y, lx: h.x, ly: h.y, inside: x >= 0 && y >= 0 && x <= MW && y <= MH };
  }

  /* ---------- drawing in the scene
     The first touch decides the spot. The drawing stands there facing you, like in the normal app
     (or lies on the surface). Strokes near your ink join that drawing; anywhere else starts a new one. */
  const small = document.createElement('canvas'); small.width = 96; small.height = 54;
  const sg = small.getContext('2d', { willReadFrequently: true });
  let boxes = new WeakMap(), inkStamp = '', plan = null, planAt = 0, planCost = 0;
  /** The part of a drawing that has ink on it, 0..1 from the top left. null: empty. */
  function inkBox(s) {
    const st = app.inkStamp();
    if (st !== inkStamp) { inkStamp = st; boxes = new WeakMap(); }
    if (boxes.has(s)) return boxes.get(s);
    sg.clearRect(0, 0, 96, 54); sg.drawImage(s.canvas, 0, 0, 96, 54);
    const d = sg.getImageData(0, 0, 96, 54).data;
    let x0 = 96, y0 = 54, x1 = -1, y1 = -1;
    for (let y = 0; y < 54; y++) for (let x = 0; x < 96; x++) if (d[(y * 96 + x) * 4 + 3] > 2) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const b = x1 < 0 ? null : { x0: x0 / 96, y0: y0 / 54, x1: (x1 + 1) / 96, y1: (y1 + 1) / 54 };
    boxes.set(s, b);
    return b;
  }
  const _n = new THREE.Vector3();
  /** Is this controller pointing at (or close to) the ink of a drawing? Returns how far away it is. */
  function nearInk(c, s, m) {
    const b = inkBox(s);
    if (!b) return 0;
    const h = aim(c, m);
    if (!h || Math.abs(h.x) > 0.5 || Math.abs(h.y) > 0.5) return 0;
    if (Math.abs(_n.setFromMatrixColumn(m, 2).normalize().dot(_d)) < 0.25) return 0; // seen edge-on
    const x = h.x + 0.5, y = 0.5 - h.y, ar = proj.W / proj.H, pad = Math.max(0.14, 0.35 * Math.max((b.x1 - b.x0) * ar, b.y1 - b.y0));
    return x > b.x0 - pad / ar && x < b.x1 + pad / ar && y > b.y0 - pad && y < b.y1 + pad ? h.dist : 0;
  }
  function findSpot(c, careful) {
    const layer = proj.activeLayer;
    if (app.isLocked(layer)) return { s: app.sheetOn(layer), m: boardMatrix() };
    const hit = app.sceneHit(_o.setFromMatrixPosition(c.matrixWorld).clone(), _d.set(0, 0, -1).transformDirection(c.matrixWorld).clone(), careful);
    const near = (list) => {
      let best = null;
      for (const s of list) {
        const m = app.sheetMatrix(s), dist = nearInk(c, s, m);
        if (dist && !(hit && hit.dist < dist * 0.6) && (!best || s === lastSheet || (best.s !== lastSheet && dist < best.dist))) best = { s, m, dist };
      }
      return best;
    };
    const mine = near(app.sheetsOn(proj.current, layer));
    if (mine) return mine;
    // nothing here on this frame: line up with the frames around it, so animation stays in place
    for (const d of [-1, 1, -2, 2, -3, 3]) {
      const o = near(app.sheetsOn(proj.current + d, layer));
      if (o) return { s: null, m: o.m };
    }
    // a new spot
    const o = new THREE.Vector3().setFromMatrixPosition(c.matrixWorld), dir = new THREE.Vector3(0, 0, -1).transformDirection(c.matrixWorld);
    const p = hit ? hit.point.clone() : o.addScaledVector(dir, proj.draw.dist * rig.scale.x);
    const toMe = headP.clone().sub(p), d = Math.max(0.3 * rig.scale.x, toMe.length()), n = new THREE.Vector3(), hgt = Math.max(0.5 * rig.scale.x, d * 1.15);
    const flatWall = hit && hit.flat && Math.abs(hit.normal.y) < 0.3;
    if (hit && (drawOn === 'surface' || flatWall)) n.copy(hit.normal);
    else if (!hit && Math.abs(dir.y) > 0.8) n.copy(toMe);          // straight up in the sky: tip it towards you
    else n.copy(toMe).setY(0);                                      // standing upright, facing you
    if (n.lengthSq() < 1e-6) n.set(0, 0, 1);
    n.normalize();
    const up = Math.abs(n.y) > 0.9 ? toMe.clone().setY(0).negate() : UP.clone();
    if (up.lengthSq() < 1e-6) up.set(0, 0, -1);
    const x = up.cross(n).normalize(), y = n.clone().cross(x);
    p.addScaledVector(n, 0.004 * d + 0.004 * rig.scale.x);          // just in front, so the surface doesn't cut into it
    if (hit && hit.normal.y > 0.6 && drawOn !== 'surface') p.addScaledVector(y, hgt * 0.3); // room above the ground for a character
    const m = new THREE.Matrix4().makeBasis(x.multiplyScalar(hgt * proj.W / proj.H), y.multiplyScalar(hgt), n).setPosition(p);
    return { s: null, m };
  }
  /** Keeps the spot under the pen up to date. Big imported models take longer to check, so they're checked less often. */
  function spot(c, now) {
    const t = performance.now();
    if (now || !plan || t - planAt > Math.max(50, planCost * 8)) { plan = findSpot(c, now); planAt = performance.now(); planCost = planAt - t; }
    return plan;
  }
  let strokeM = null;
  function aimBoard(c, now = false) {
    const m = drawingWith === c && strokeM ? strokeM : drawOn === 'board' ? boardMatrix() : spot(c, now).m;
    const h = aim(c, m);
    return h && { m, s: drawOn === 'board' ? sheet() : plan?.s,  pt: { x: (h.x + 0.5) * proj.W, y: (0.5 - h.y) * proj.H }, dist: h.dist, lx: h.x, ly: h.y, inside: Math.abs(h.x) <= 0.5 && Math.abs(h.y) <= 0.5 };
  }
  function letGo(c) {
    const p = pressing;
    if (p?.c === c && p.late) { pressing = null; hits.find((h) => h.id === p.id)?.fn(); shadowsDue = 3; }
  }
  function liftPress() { const id = pressing.id; pressing = null; hits.find((h) => h.id === id)?.up?.(); shadowsDue = 3; }
  const isPen = (c) => c.userData.handed === hand || c.userData.handed === 'none';
  function pressure(c) {
    const gp = c.userData.src?.gamepad, hasTrigger = gp && !c.userData.src.hand;
    return hasTrigger ? clamp(gp.buttons[0]?.value || 0.5, 0.15, 1) : 1;
  }
  function buzz(c, s = 0.3, ms = 15) { try { c.userData.src?.gamepad?.hapticActuators?.[0]?.pulse(s, ms); } catch { /* no rumble */ } }

  function press(c) {
    if (!vr.active || drawingWith || held.has(c)) return;
    if (!(isPen(c) && aimMenu(c)?.inside) && grabBone(c)) return;
    if (be && !(isPen(c) && aimMenu(c)?.inside)) { armClick(c); return; }
    if (!isPen(c)) return;
    const m = aimMenu(c);
    if (m?.inside) {
      const hit = hits.findLast((h) => m.x >= h.x && m.x <= h.x + h.w && m.y >= h.y && m.y <= h.y + h.h);
      if (hit) { if (!hit.quiet) buzz(c); if (hit.drag || hit.late) pressing = { c, id: hit.id, late: hit.late, y: m.y }; if (!hit.late) hit.fn(m.x, m.y, true); shadowsDue = 3; }
      return;
    }
    if (app.playing() || grab || be) return;
    if (app.tool() === 'camera') { // Select: drag a handle, or pick what you point at
      gizAim(c, 'pointerHover');
      if (takeHandle(c)) return;
      buzz(c); app.pickRay(...rayOf(c)); shadowsDue = 3;
      const got = app.picked();
      if (got) vr.toast(`Picked ${got.name}. Drag its handles, or hold a grip.`);
      return;
    }
    if (app.tool() === 'picker') { buzz(c); app.pickRayColor(...rayOf(c)); shadowsDue = 3; return; }
    const b = aimBoard(c, true), overCam = drawOn !== 'board' && !b?.s && camUnder(c);
    if (!b?.inside || overCam) {
      const sc = overCam || camUnder(c); // point at a camera in the scene to hop in it
      if (sc) { buzz(c); hopInto(sc.cam); }
      return;
    }
    const l = activeLayer();
    if (!l) return;
    if (!l.visible) { vr.toast('This layer is hidden. Show it to draw.'); return; }
    if (l.media) { vr.toast(`${l.name} is imported. Pick or add another layer to draw.`); return; }
    if (!b.s && (app.tool() === 'eraser' || app.tool() === 'fill') && drawOn !== 'board') { vr.toast(app.tool() === 'fill' ? 'Point inside a shape you drew to fill it' : 'Point at your drawing to erase it'); return; }
    let s = b.s;
    if (!s) {
      s = app.sheetsOn(proj.current, l.id).find((x) => !inkBox(x)); // an emptied drawing (after Undo) gets used again
      if (s && !app.isLocked(l.id)) app.setSheetMatrix(s, b.m);
      if (!s) s = app.makeSheet(l.id, app.isLocked(l.id) ? null : b.m);
    }
    lastSheet = s; strokeM = b.m.clone();
    if (app.tool() === 'fill') { app.fill(b.pt, s); return; }
    app.strokeStart(s, b.pt, pressure(c), performance.now());
    drawingWith = c;
  }
  const rayOf = (c) => [new THREE.Vector3().setFromMatrixPosition(c.matrixWorld), new THREE.Vector3(0, 0, -1).transformDirection(c.matrixWorld)];
  /* The app's own Move / Turn / Size handles. They expect a mouse in front of a camera, so they get
     a camera that sits in the controller and looks along its ray. */
  const aimCam = new THREE.PerspectiveCamera(50, 1, 0.01, 2000);
  function gizAim(c, what, button = -1) {
    const giz = app.gizmo;
    if (!giz.object) return;
    c.matrixWorld.decompose(aimCam.position, aimCam.quaternion, new THREE.Vector3());
    aimCam.updateMatrixWorld(true);
    giz.camera = aimCam; giz[what]({ x: 0, y: 0, button }); giz.camera = cam;
    // a drawing is flat, so its depth handle (which points right at you) resizes the whole thing instead
    if (what === 'pointerHover' && giz.mode === 'scale' && giz.axis?.includes('Z') && app.isFlat(giz.object)) giz.axis = 'XYZ';
  }
  /** Takes hold of the handle under the ray. Returns false if there isn't one. */
  function takeHandle(c) {
    const giz = app.gizmo;
    if (!giz.object || !giz.axis) return false;
    if (giz.mode === 'scale' && giz.axis === 'XYZ') {
      // the middle Size handle: point up or right for bigger, down or left for smaller
      sizing = { from: giz.object.scale.clone(), d: rayOf(c)[1], x: new THREE.Vector3(1, 0, 0).applyQuaternion(headQ), y: new THREE.Vector3(0, 1, 0).applyQuaternion(headQ) };
      app.grabStart();
    } else {
      gizAim(c, 'pointerDown', 0);
      if (!giz.dragging) return false;
    }
    gizDrag = c; buzz(c);
    return true;
  }
  function moveHandle(c) {
    shadowsDue = 1;
    if (!sizing) { gizAim(c, 'pointerMove'); return; }
    const by = rayOf(c)[1].sub(sizing.d);
    app.gizmo.object.scale.copy(sizing.from).multiplyScalar(clamp(Math.exp((by.dot(sizing.x) + by.dot(sizing.y)) * 2.2), 0.05, 20));
    app.gizmo.object.updateMatrixWorld(true);
    app.grabMove();
  }
  function dropHandle() {
    if (!gizDrag) return;
    if (sizing) { sizing = null; app.grabEnd(); } else app.gizmo.pointerUp({ x: 0, y: 0, button: 0 });
    gizDrag = null; shadowsDue = 3;
  }
  const camUnder = (c) => app.camAt(...rayOf(c));
  /** Same as Hop in camera in the normal app: the shot becomes that camera's, and you stand where it is. */
  function hopInto(sc) { app.hopIn(sc, headP, headQ); } // rideCamera does the rest
  function finishStroke() { drawingWith = null; strokeM = null; app.strokeEnd(); plan = null; }

  /* ---------- grabbing the board: one grip moves and turns it, two grips resize it */
  function take(c) {
    if (!vr.active || drawingWith || gizDrag || held.has(c)) return;
    if (!(isPen(c) && aimMenu(c)?.inside) && grabBone(c)) return;
    if (!world && !grab && isPen(c)) {
      if (aimMenu(c)?.inside) { gripPress = c; press(c); return; }     // the grip presses menu buttons too
      if (app.tool() === 'camera' && !app.playing()) {
        // ...and grabs the Move / Turn / Size handles. The middle of the Move and Turn handles is "just hold it".
        gizAim(c, 'pointerHover');
        const giz = app.gizmo;
        if (giz.object && giz.axis && !(giz.mode !== 'scale' && /^(XYZE?|E)$/.test(giz.axis))) { if (takeHandle(c)) return; }
        if (!giz.object) app.pickRay(...rayOf(c));                       // nothing picked yet: pick up what you point at
      }
    }
    if (be) return; // your hands are the character's hands now
    if (world) { world.hands.push(c); buzz(c); holdWorld(); return; }
    const free = !grab && !app.grabTarget() && drawOn !== 'board' && !(isPen(c) && !app.playing() && spot(c, true).s);
    if (free) { world = { hands: [c] }; buzz(c); holdWorld(); return; } // nothing under the pen: grab the world itself
    if (app.playing()) return;
    const thing = grab?.thing || app.grabTarget(); // a model, light, camera or drawing picked in the menu
    if (!thing && app.isLocked(proj.activeLayer)) { vr.toast('This layer is locked to the camera'); return; }
    if (!grab && thing) { grab = { hands: [], thing }; app.grabStart(); }
    if (!grab) {
      const s = (drawOn !== 'board' && isPen(c) && spot(c, true).s) || sheet();
      if (!s && drawOn !== 'board') { vr.toast('Nothing drawn on this layer yet'); return; }
      lastSheet = s; grab = { hands: [], s, was: s?.xf || null };
    }
    if (!grab.hands.includes(c)) grab.hands.push(c);
    buzz(c); regrip();
  }
  /* ---------- grabbing the world: one grip pulls you along, two grips size it, turn it and move it */
  function holdWorld() {
    rig.updateMatrixWorld(true);
    world.at = world.hands.map(posOf);
  }
  function moveWorld() {
    const [a, b] = world.hands, [A, B] = world.at;
    if (b) {
      const d = a.position.distanceTo(b.position), was = B.clone().sub(A), now = b.position.clone().sub(a.position);
      if (d > 0.03) rig.scale.setScalar(clamp(A.distanceTo(B) / d, 0.1, 30));
      if (Math.hypot(was.x, was.z) > 0.3 * was.length() && Math.hypot(now.x, now.z) > 0.3 * now.length()) rig.quaternion.setFromAxisAngle(UP, Math.atan2(was.x, was.z) - Math.atan2(now.x, now.z));
      const mid = a.position.clone().add(b.position).multiplyScalar(0.5 * rig.scale.x).applyQuaternion(rig.quaternion);
      rig.position.copy(A).add(B).multiplyScalar(0.5).sub(mid);
    } else rig.position.add(A).sub(posOf(a));
    if (app.groundOn()) rig.position.y = Math.max(lowest(), rig.position.y);
    rig.updateMatrixWorld(true);
  }
  /* ---------- posing: either hand, trigger or grip, takes hold of the joint it points at */
  function grabBone(c) {
    const rig = app.rig();
    if (!rig || grab || world || gizDrag) return false;
    const j = joints.aim(...rayOf(c));
    if (!j) return false;
    for (const h of held.values()) if (h.i === j.i) return false; // the other hand has it
    if (!held.size) app.poseStart();
    held.set(c, { i: j.i, move: holdBone(rig, j.i, boneMode, c.matrixWorld, app.rigRoot()) });
    buzz(c);
    return true;
  }
  function dropBone(c) {
    if (!held.delete(c)) return;
    if (!held.size) { app.poseEnd(); shadowsDue = 3; }
  }
  function moveBones(dt) {
    for (const [c, h] of held) h.move(c.matrixWorld, stick(c).y * dt * 1.5); // the stick pushes it away or pulls it closer
    shadowsDue = 1;
  }
  function release(c) {
    if (world?.hands.includes(c)) {
      const two = world.hands.length > 1;
      world.hands.splice(world.hands.indexOf(c), 1);
      if (two) { vr.toast(sizeText()); holdWorld(); } else { world = null; plan = null; }
      return;
    }
    if (!grab || !grab.hands.includes(c)) return;
    grab.hands.splice(grab.hands.indexOf(c), 1);
    if (grab.hands.length) { regrip(); return; }
    if (grab.thing) { app.grabEnd(); shadowsDue = 3; }
    if (grab.s) app.undoableMove(grab.s, grab.was);
    grab = null; plan = null;
  }
  const posOf = (c) => new THREE.Vector3().setFromMatrixPosition(c.matrixWorld);
  function regrip() {
    if (grab.thing) grab.thing.updateWorldMatrix(true, false);
    const m = (grab.thing ? grab.thing.matrixWorld : grab.s ? app.sheetMatrix(grab.s) : boardMatrix()).clone(), [a, b] = grab.hands;
    if (b) { const pa = posOf(a), pb = posOf(b); grab.two = { m, d: Math.max(0.02, pa.distanceTo(pb)), mid: pa.add(pb).multiplyScalar(0.5) }; } else { grab.two = null; grab.rel = a.matrixWorld.clone().invert().multiply(m); }
  }
  function setHeld(m) {
    if (!grab.thing) { setBoard(m, grab.s); return; }
    const t = grab.thing;
    t.parent.updateWorldMatrix(true, false);
    t.parent.matrixWorld.clone().invert().multiply(m).decompose(t.position, t.quaternion, t.scale);
    app.grabMove(); shadowsDue = 1;
  }
  function moveGrab(dt) {
    const [a, b] = grab.hands;
    if (b) {
      const pa = posOf(a), pb = posOf(b), k = grab.thing && !app.canResize(grab.thing) ? 1 : clamp(pa.distanceTo(pb) / grab.two.d, 0.1, 12), mid = pa.add(pb).multiplyScalar(0.5);
      const o = grab.two.mid;
      setHeld(new THREE.Matrix4().makeTranslation(mid.x, mid.y, mid.z)
        .multiply(new THREE.Matrix4().makeScale(k, k, k)).multiply(new THREE.Matrix4().makeTranslation(-o.x, -o.y, -o.z)).multiply(grab.two.m));
    } else {
      const y = stick(a).y; // push away or pull closer
      if (y) grab.rel.premultiply(new THREE.Matrix4().makeTranslation(0, 0, y * dt * 2));
      setHeld(a.matrixWorld.clone().multiply(grab.rel));
    }
  }

  /* ---------- sticks and buttons */
  function stick(c) {
    const ax = c.userData.src?.gamepad?.axes;
    if (!ax || c.userData.src.hand) return { x: 0, y: 0 };
    const o = ax.length >= 4 ? 2 : 0, f = (v = 0) => (Math.abs(v) < DEAD ? 0 : v);
    return { x: f(ax[o]), y: f(ax[o + 1]) };
  }
  function pressed(c, n) {
    const now = !!c.userData.src?.gamepad?.buttons[n]?.pressed && !c.userData.src.hand, k = c.userData.i + ':' + n, was = btnWas.get(k);
    btnWas.set(k, now);
    return now && !was;
  }
  const UP = new THREE.Vector3(0, 1, 0), TURN_SPEED = THREE.MathUtils.degToRad(110);
  let toldLock = 0;
  function controls(dt) {
    const wantWalk = new THREE.Vector3(); let wantTurn = 0, wantRise = 0;
    for (const c of ctrls) {
      if (!c.userData.src) continue;
      const st = stick(c), pen = c.userData.handed === hand, busy = grab?.hands.includes(c) || !!world || held.has(c);
      if (!pen && !busy && (st.x || st.y)) {
        const yaw = new THREE.Euler().setFromQuaternion(headQ, 'YXZ').y;
        wantWalk.set(st.x, 0, st.y).applyAxisAngle(UP, yaw).multiplyScalar(be ? app.walkSpeed() / 2.6 * 1.45 * be.me.size : app.walkSpeed() * rig.scale.x);
      }
      const onMenu = pen && !busy && aimMenu(c)?.inside;
      if (onMenu) { if (st.y) panel.scrollBy(st.y * dt * 1600); snapReady = false; }
      if (pen && !busy && !onMenu) {
        if (smoothTurn) {
          // a gentle push turns slowly, a full push turns faster
          const push = Math.max(0, (Math.abs(st.x) - DEAD) / (1 - DEAD));
          if (Math.abs(st.x) >= Math.abs(st.y)) wantTurn = -Math.sign(st.x) * push ** 1.5 * TURN_SPEED;
        } else {
          if (Math.abs(st.x) > 0.7 && snapReady && !be?.lock) { turn(-Math.sign(st.x) * Math.PI / 6); snapReady = false; }
          if (Math.abs(st.x) < 0.35) snapReady = true;
        }
        if (st.y && !be && Math.abs(st.y) > Math.abs(st.x)) wantRise = -st.y * 2 * rig.scale.x;
      }
      const b4 = pressed(c, 4), b5 = pressed(c, 5), b3 = pressed(c, 3), b7 = pressed(c, 7);
      if (b7 || (b3 && !pen)) { buzz(c); toggleMenu(); } // the three-lines button, or click the walking stick
      if (drawingWith || held.size) continue;
      if (be) { if (b4 && pen) { buzz(c); be.rec ? stopRecord() : startRecord(); } continue; }
      if (b4) { buzz(c); pen ? app.undo() : app.step(-1); }
      if (b5) { buzz(c); pen ? app.redo() : app.step(1); }
    }
    if (be?.lock) {
      if ((wantWalk.lengthSq() || wantTurn) && performance.now() - toldLock > 5000) { toldLock = performance.now(); vr.toast('The pose is locked. Turn off Lock pose in the menu to walk.'); }
      wantWalk.set(0, 0, 0); wantTurn = 0;
    }
    // speed up and slow down gently, so nothing jerks
    const ease = 1 - Math.exp(-dt * 12);
    walkV.lerp(wantWalk, ease); turnV += (wantTurn - turnV) * ease; riseV += (wantRise - riseV) * ease;
    if (!wantTurn && Math.abs(turnV) < 0.004) turnV = 0;
    if (walkV.lengthSq() < 1e-6) walkV.set(0, 0, 0);
    if (turnV) turn(turnV * dt);
    rig.position.addScaledVector(walkV, dt); rig.position.y += riseV * dt;
    if (be) rig.position.y = be.lock ? be.y : be.floor;
    else if (app.groundOn()) rig.position.y = Math.max(lowest(), rig.position.y);
    rig.updateMatrixWorld(true);
  }
  function turn(a) {
    const up = new THREE.Vector3(0, 1, 0);
    const mid = headP.clone().add(ahead()); // from behind, you circle around the character
    rig.position.sub(mid).applyAxisAngle(up, a).add(mid);
    rig.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(up, a));
  }

  /* ---------- every frame in the headset */
  const headLocal = new THREE.Matrix4();
  function standAtShot() {
    const lp = new THREE.Vector3().setFromMatrixPosition(headLocal), lyaw = new THREE.Euler().setFromRotationMatrix(headLocal, 'YXZ').y;
    const v = app.shotView(), yaw = new THREE.Euler().setFromQuaternion(v.q, 'YXZ').y - lyaw;
    rig.quaternion.setFromAxisAngle(UP, yaw);
    rig.position.copy(v.p).sub(lp.multiplyScalar(rig.scale.x).applyQuaternion(rig.quaternion));
    if (app.groundOn()) rig.position.y = Math.max(lowest(), rig.position.y);
    rig.updateMatrixWorld(true);
    walkV.set(0, 0, 0); turnV = riseV = 0;
  }
  function readHead(frame) {
    const pose = frame?.getViewerPose(renderer.xr.getReferenceSpace());
    if (!pose) return false;
    headM.fromArray(pose.transform.matrix);
    if (!placed) {
      rig.scale.setScalar(1);
      headLocal.copy(headM);
      standAtShot(); // you start exactly where the shot is filmed from, looking the same way
      boardM.copy(app.shotMatrix(1.6));
      placed = true;
    }
    headLocal.copy(headM);
    headM.premultiply(rig.matrixWorld);
    headM.decompose(headP, headQ, new THREE.Vector3());
    return true;
  }
  function placeMenu(dt) {
    const off = ctrls.find((c) => c.userData.src && c.userData.handed !== 'none' && c.userData.handed !== hand && c.visible);
    const k = rig.scale.x, want = new THREE.Vector3();
    if (off) want.setFromMatrixPosition(off.matrixWorld).add(new THREE.Vector3(0, 0.27 * k, 0));
    else want.copy(headP).add(new THREE.Vector3(-0.55, -0.1, -0.75).multiplyScalar(k).applyAxisAngle(new THREE.Vector3(0, 1, 0), new THREE.Euler().setFromQuaternion(headQ, 'YXZ').y));
    // with no hand to sit on it waits in the air, and only follows once you've moved away
    if (off || !menu.userData.set || menu.position.distanceTo(want) > 0.9 * k) {
      menu.position.lerp(want, menu.userData.set && off ? 1 - Math.exp(-dt * 25) : 1);
      menu.userData.set = true;
    }
    menu.scale.setScalar(k);
    menu.lookAt(headP);
    menu.updateMatrixWorld(true);
  }
  let lastFrame = -1, skyStamp = '', skyAt = -1e9;
  const skyRT = new THREE.WebGLCubeRenderTarget(1024, { type: THREE.HalfFloatType, colorSpace: THREE.LinearSRGBColorSpace });
  skyRT.isXRRenderTarget = true; // gives the picture the same final colors as the screen
  const skyCam = new THREE.CubeCamera(0.5, 2000, skyRT);
  const skyBox = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthTest: false, depthWrite: false, fog: false, toneMapped: false, uniforms: { sky: { value: skyRT.texture } },
    vertexShader: 'varying vec3 d; void main() { d = position; mat4 v = viewMatrix; v[3] = vec4(0.0, 0.0, 0.0, 1.0); gl_Position = projectionMatrix * v * vec4(position, 1.0); }',
    fragmentShader: 'uniform samplerCube sky; varying vec3 d; void main() { gl_FragColor = vec4(textureCube(sky, d).rgb, 1.0); #include <colorspace_fragment>\n }'.replace('#include', '\n#include'),
  }));
  skyBox.renderOrder = -100; skyBox.frustumCulled = false;
  /** Paints the sky, clouds, sun and stars once onto a box around you, instead of working them out for both eyes all the time. */
  function bakeSky(time) {
    const st = app.skyStamp();
    if (st !== skyStamp && time - skyAt > 250) {
      skyStamp = st; skyAt = time;
      const keep = new Set(app.skyParts()), was = scene.children.map((c) => c.visible);
      for (const c of scene.children) if (!keep.has(c)) c.visible = false;
      renderer.shadowMap.needsUpdate = false;
      skyCam.position.set(headP.x, Math.max(1, headP.y), headP.z);
      skyCam.update(renderer, scene);
      scene.children.forEach((c, i) => { c.visible = was[i]; });
      shadowsDue = Math.max(2, shadowsDue);
    }
  }
  function tick(time, frame) {
    if (!vr.active) return;
    const dt = Math.min(0.1, (time - last) / 1000 || 0); last = time;
    if (!readHead(frame)) return;
    if (!proj.frames[proj.current]) { renderer.render(scene, cam); return; } // a project is being opened
    if (projKey !== app.projKey()) {
      // a different project: its own picture size, its own shot
      be = null;
      if (projKey) { live.material.map.dispose(); plan = strokeM = lastSheet = null; shotFov = 0; standAtShot(); boardM.copy(app.shotMatrix(1.6)); skyStamp = ''; frameNo = 0; readHead(frame); }
      projKey = app.projKey();
    }
    controls(dt); eyes();
    if (world) moveWorld();
    if (grab) moveGrab(dt);
    if (held.size) moveBones(dt);
    rideCamera();
    app.advance(dt);
    beTick(dt); drawSign();
    menu.visible = menuOpen;
    if (menuOpen) placeMenu(dt);

    const playing = app.playing();
    hover = null; dot.visible = false; ring.visible = false;
    let onto = null; // what the pen is on
    for (const c of ctrls) {
      const u = c.userData, pen = isPen(c);
      u.ray.visible = pen && !!u.src; u.tip.visible = u.body.visible = !!u.src && !u.src.hand;
      u.tip.material.color.set(app.tool() === 'eraser' ? '#ff9ecb' : pen ? brush.color : '#9fd8ff');
      if (be) { u.tip.visible = u.body.visible = !!be.behind && !!u.src && !u.src.hand; u.ray.visible = pen && !!u.src && !!aimMenu(c)?.inside; }
      if (!pen || !u.src) continue;
      let len = 3 * rig.scale.x;
      const m = drawingWith === c ? null : aimMenu(c), sel = app.tool() === 'camera', b = playing || grab || world || sel || be || m?.inside ? null : aimBoard(c);
      if (b) onto = b.m;
      if (pressing?.c === c && pressing.late && m) {
        hover = pressing.id;
        if (Math.abs(m.y - pressing.y) > 45) { // dragging over buttons scrolls the page
          const s = hits.find((h) => h.id === 'pscroll');
          pressing = s ? { c, id: 'pscroll' } : null; s?.fn(m.x, m.y, true);
        }
      } else if (pressing?.c === c && m) { hover = pressing.id; hits.find((h) => h.id === pressing.id)?.fn(m.x, m.y); }
      if (m?.inside) {
        len = m.dist; dot.visible = true; dot.position.set(m.lx, m.ly, 0.001);
        if (!pressing) hover = hits.findLast((h) => m.x >= h.x && m.x <= h.x + h.w && m.y >= h.y && m.y <= h.y + h.h)?.id || null;
      } else if (b && (b.inside || drawingWith === c)) {
        len = b.dist; ring.visible = true;
        const r = Math.max(2, app.size() / 2);
        ring.position.set(b.lx, b.ly, 0); ring.scale.set(r / proj.W, r / proj.H, 1);
        if (drawingWith === c) app.strokeMove(b.pt, pressure(c), performance.now());
      }
      if (sel && !playing && !grab && !world) {
        if (gizDrag === c) moveHandle(c); else if (!m?.inside) gizAim(c, 'pointerHover'); else app.gizmo.axis = null;
        if (app.gizmo.object && (app.gizmo.axis || gizDrag)) len = Math.max(0.2, app.gizmo.worldPosition.distanceTo(posOf(c)));
      }
      const sc = !be && !sel && !playing && !drawingWith && !m?.inside && (!b?.inside || (drawOn !== 'board' && !b.s)) ? camUnder(c) : null;
      if (sc) { len = sc.dist; ring.visible = false; }
      u.ray.material.color.set(sc ? '#ffd23f' : '#ffffff');
      u.ray.scale.z = len / rig.scale.x;
    }

    const bones = app.rig(), hot = new Set([...held.values()].map((h) => h.i));
    joints.group.visible = !!bones;
    if (bones) {
      app.rigRoot().updateMatrixWorld(true);
      for (const c of ctrls) {
        if (!c.userData.src || held.has(c) || grab || world || gizDrag || (isPen(c) && aimMenu(c)?.inside)) continue;
        const j = joints.aim(...rayOf(c));
        c.userData.ray.visible = true; // the other hand can grab bones too, so it gets a ray
        if (j) { hot.add(j.i); c.userData.ray.scale.z = j.dist / rig.scale.x; }
        else if (!isPen(c)) c.userData.ray.scale.z = 3;
      }
      joints.update(bones, headP, rig.scale.x, hot);
    }
    board.visible = !playing;
    paper.visible = edge.visible = drawOn === 'board';
    board.matrix.copy(drawOn === 'board' ? boardMatrix() : onto || boardM); board.matrixWorldNeedsUpdate = true;
    paper.material.opacity = whitePaper ? 1 : 0.1;
    app.composite();
    const st = app.strokeOpacity();
    live.visible = st != null;
    if (live.visible) { live.material.depthTest = proj.draw.front === false; live.material.opacity = st; live.material.map.needsUpdate = true; }

    const v = app.shotView();
    shot.position.copy(v.p); shot.quaternion.copy(v.q);
    finder.visible = !!hopCam && !playing;
    if (finder.visible) { drawFinder(hopCam.name, v.fov); finder.position.copy(v.p); finder.quaternion.copy(v.q); finder.scale.setScalar(rig.scale.x); }
    shot.visible = !playing && !hopCam && app.shotFree() && v.p.distanceTo(headP) > 0.7 * rig.scale.x;
    app.showCams(headP, 0.6 * rig.scale.x); // hide the one you're standing in
    if (v.fov !== shotFov) {
      shotFov = v.fov;
      const y = Math.tan(THREE.MathUtils.degToRad(v.fov) / 2) * 1.4, x = y * proj.W / proj.H, P = [[-x, -y], [x, -y], [x, y], [-x, y]].map(([a, b]) => [a, b, -1.4]);
      shotLines.geometry.setFromPoints(P.flatMap((p, i) => [[0, 0, 0], p, p, P[(i + 1) % 4]]).map((p) => new THREE.Vector3(...p)));
    }
    if (scene.background?.isTexture) {
      // the two-color sky wraps around you instead of sticking to your face
      if (scene.background !== skyRound) { skyRound?.dispose(); skyRound = scene.background.clone(); skyRound.mapping = THREE.EquirectangularReflectionMapping; skyRound.needsUpdate = true; scene.background = skyRound; }
    }
    if (menuOpen) drawMenu();
    screen.visible = showing() && !!screen.material.uniforms.map.value;
    // shadows and sky are slow on headsets, so they're only redone when something changes
    if (proj.current !== lastFrame || frameNo++ < 4) { lastFrame = proj.current; if (frameNo < 5 || app.sceneMoves()) shadowsDue = Math.max(1, shadowsDue); }
    bakeSky(time);
    // what's close to you or to the filming camera is sharp, wherever you go
    if (app.lookNear(headP, rig.scale.x)) shadowsDue = Math.max(1, shadowsDue);
    renderer.shadowMap.needsUpdate = shadowsDue > 0; if (shadowsDue) shadowsDue--;
    // the real sky objects rest while the painted one shows
    const parts = app.skyParts(), vis = parts.map((c) => c.visible), bg = scene.background;
    for (const c of parts) c.visible = false;
    scene.background = null;
    if (be && !be.behind) showHead(false); // from inside, its face would be in your eyes
    renderer.render(scene, cam);
    if (be && !be.behind) showHead(true);
    parts.forEach((c, i) => { c.visible = vis[i]; }); scene.background = bg;
    paintScreen(time);
  }

  /* ---------- in and out */
  async function supported() { try { return !!(await navigator.xr?.isSessionSupported('immersive-vr')); } catch { return false; } }
  vr.supported = supported;
  // some headsets let a page straight into VR (coming from another VR page, or opened as an app)
  navigator.xr?.addEventListener?.('sessiongranted', () => { app.whenReady().then(() => enter().catch(() => {})); });
  /** Puts your feet on the ground, so you can look a character in the eye. */
  vr.land = () => { if (!app.groundOn()) return; rig.position.y = 0; rig.updateMatrixWorld(true); headP.y = Math.min(headP.y, 1.6 * rig.scale.x); };
  vr.holding = () => held.size > 0;
  vr.nearCam = (o, d) => app.camAt(o, d)?.cam;
  vr.repaint = () => { panel.touch(); menuKey = ''; };
  vr.things = [rig, board, menu, shot, skyBox, joints.group, finder, app.friendsGroup];
  /** A spot in front of you, facing you. */
  vr.inFront = (dist, down = 0) => {
    const y = new THREE.Euler().setFromQuaternion(headQ, 'YXZ').y, q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, y, 0));
    return { p: headP.clone().add(new THREE.Vector3(0, -down, -dist).multiplyScalar(rig.scale.x).applyQuaternion(q)), q, k: rig.scale.x };
  };
  async function enter() {
    if (session) return;
    // asked for straight away: headsets only allow this right after a tap
    session = await navigator.xr.requestSession('immersive-vr', { requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking', 'layers'] });
    session.addEventListener('end', ended);
    try {
      app.before();
      placed = false; menuKey = ''; menu.userData.set = false; last = performance.now();
      live.material.map = new THREE.CanvasTexture(app.previewCanvas);
      live.material.map.colorSpace = THREE.SRGBColorSpace; live.material.needsUpdate = true;
      scene.add(rig, board, menu, shot, skyBox, joints.group, finder); hopCam = hopFrom = null;
      menuOpen = true; projKey = ''; plan = strokeM = lastSheet = null; openPage('quick'); skyStamp = ''; frameNo = 0; lastFrame = -1;
      oldShadowAuto = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false;
      app.gizmo.camera = cam;
      renderer.xr.enabled = true;
      renderer.xr.setReferenceSpaceType('local-floor');
      vr.active = true;
      await renderer.xr.setSession(session);
      renderer.xr.setFoveation(1);
      renderer.setAnimationLoop(tick);
    } catch (e) { const s = session; await s?.end().catch(() => {}); throw e; }
  }
  function exit() { session?.end().catch(() => {}); }
  function ended() {
    if (!session) return;
    session = null;
    if (drawingWith) finishStroke();
    dropHandle(); world = null;
    if (be) leaveModel();
    for (const c of [...held.keys()]) dropBone(c);
    for (const c of [...(grab?.hands || [])]) release(c);
    pressing = null; btnWas.clear();
    vr.active = false;
    // three.js tidies up after its own session in this same event, so finish just after it
    setTimeout(() => {
      renderer.setAnimationLoop(null);
      renderer.xr.enabled = false;
      renderer.shadowMap.autoUpdate = oldShadowAuto;
      if (hopCam && hopFrom) app.camMoved(hopCam, hopFrom.p, hopFrom.q);
      hopCam = hopFrom = null;
      scene.remove(rig, board, menu, shot, skyBox, joints.group, finder); panel.hide();
      live.material.map?.dispose(); live.material.map = null;
      skyRound?.dispose(); skyRound = null;
      app.after();
    }, 0);
  }
  return vr;
}
