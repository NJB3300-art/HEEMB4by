// heemb4by "hop in model" – you become an imported character. Your head moves its head, your hands
// move its hands, and its feet take real steps whenever you move: each foot stays planted where it
// landed until it's that foot's turn to swing.
import * as THREE from 'three';
import { SKIP, SMALL, facing, writePose } from './poser.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z), Q = () => new THREE.Quaternion();
const UP = V(0, 1, 0);
const { clamp, lerp } = THREE.MathUtils;
const ease = (t) => t * t * (3 - 2 * t);
const posOf = (b) => V().setFromMatrixPosition(b.matrixWorld);
const turnOf = (b) => { const q = Q(); b.matrixWorld.decompose(V(), q, V()); return q; };
const yawQ = (a) => Q().setFromAxisAngle(UP, a);
const yawOf = (q) => { const f = V(0, 0, -1).applyQuaternion(q); return Math.hypot(f.x, f.z) > 0.15 ? Math.atan2(-f.x, -f.z) : null; };
const near = (a) => Math.atan2(Math.sin(a), Math.cos(a));
/** A turn whose first axis runs along `a` and whose second leans towards `b`. */
function frame(a, b) {
  const x = a.clone().normalize(), y = b.clone().addScaledVector(x, -b.dot(x));
  if (y.lengthSq() < 1e-8) y.set(x.y, -x.x, 0.01).addScaledVector(x, -(x.y * x.x - x.x * x.y + 0.01 * x.z));
  y.normalize();
  return Q().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, V().crossVectors(x, y)));
}
function setTurn(b, q) {
  b.quaternion.copy(turnOf(b.parent).invert().multiply(q)).normalize();
  b.updateMatrixWorld(true);
}
function setPlace(b, p) { b.position.copy(b.parent.worldToLocal(p.clone())); b.updateMatrixWorld(true); }

/** Works out which bone is which. Returns null if there's no head or no pair of hands. */
export function findBody(rig) {
  const top = (re, not) => rig.map((r, i) => i).filter((i) => {
    const ok = (k) => re.test(rig[k].name) && !not?.test(rig[k].name) && !SKIP.test(rig[k].name) && !SMALL.test(rig[k].name);
    if (rig[i].hidden || !ok(i)) return false;
    for (let u = rig[i].up; u >= 0; u = rig[u].up) if (ok(u)) return false;
    return true;
  });
  const limb = (i) => { const out = [i]; for (let u = rig[i].up; u >= 0 && u !== rig.hips && out.length < 3; u = rig[u].up) if (!SKIP.test(rig[u].name)) out.push(u); return out.length === 3 ? out : null; };
  const pair = (list) => { const l = list.map(limb).filter(Boolean); return l.length >= 2 ? l.slice(0, 2) : null; };
  const head = top(/head/i, /forehead/i)[0], arms = pair(top(/hand|wrist/i)), legs = pair(top(/foot|ankle/i));
  if (head === undefined || !arms) return null;
  const spine = []; for (let u = rig[head].up; u >= 0 && u !== rig.hips; u = rig[u].up) if (!SKIP.test(rig[u].name)) spine.unshift(u);
  return { head, arms, legs, spine, neck: spine.length > 1 ? spine[spine.length - 1] : -1 };
}

/** root: the group that carries the character. base: how it stood when it was imported. */
export function createAvatar(rig, root, base) {
  const body = findBody(rig);
  if (!body) return null;
  const B = (i) => rig[i].bone;

  /* ---------- a neutral stance to work from: standing straight, the way it was modelled */
  writePose(rig, base); root.updateMatrixWorld(true);
  const bind = new Map();
  root.traverse((o) => { if (o.isSkinnedMesh) o.skeleton.bones.forEach((b, i) => { if (b && !bind.has(b)) { const q = Q(); o.skeleton.boneInverses[i].clone().invert().decompose(V(), q, V()); bind.set(b, q); } }); });
  for (const r of rig) {
    const p = r.up >= 0 ? rig[r.up].bone : null;
    if (!p || r.small || !bind.has(r.bone) || !bind.has(p)) continue;
    const rel = bind.get(p).clone().invert().multiply(bind.get(r.bone));
    if (r.bone.parent !== p) rel.premultiply(turnOf(p).invert().multiply(turnOf(r.bone.parent)).invert());
    r.bone.quaternion.copy(rel);
  }
  root.updateMatrixWorld(true);
  const hips = B(rig.hips);
  const sideways = () => { // from the character's left to its right
    const [a, b] = (body.legs || body.arms).map((l) => l[2]);
    return posOf(B(b)).sub(posOf(B(a)));
  };
  const f0 = facing(rig, root), right = V().crossVectors(f0, UP).normalize();
  if (sideways().dot(right) < 0) { body.legs?.reverse(); if (!body.legs) body.arms.reverse(); }
  { // stand the hips up straight
    const up = posOf(B(body.head)).sub(posOf(hips)).normalize();
    const from = frame(up, sideways()), to = frame(UP, right);
    setTurn(hips, to.multiply(from.invert()).multiply(turnOf(hips)));
  }
  { const [a, b] = body.arms.map((l) => posOf(B(l[2]))); if (b.sub(a).dot(right) < 0) body.arms.reverse(); }
  // put its soles on the floor
  const floor0 = posOf(root).y;
  let box = new THREE.Box3().setFromObject(root, true);
  setPlace(hips, posOf(hips).add(V(0, floor0 - box.min.y, 0)));
  const tall = box.max.y - box.min.y, crown = floor0 + tall;

  // everything below is measured from the spot between its feet, looking down -z
  const hip0 = posOf(hips), look = Math.atan2(-f0.x, -f0.z), rootLook = near(look - yawOfRoot());
  function yawOfRoot() { const f = V(0, 0, 1).applyQuaternion(turnOf(root)); return Math.atan2(f.x, f.z); }
  const at0 = V(hip0.x, floor0, hip0.z), back = yawQ(look).invert();
  const N = rig.map(({ bone }) => ({ p: posOf(bone).sub(at0).applyQuaternion(back), q: back.clone().multiply(turnOf(bone)), l: bone.quaternion.clone(), lp: bone.position.clone() }));
  const rootOff = posOf(root).sub(at0).applyQuaternion(back);
  const n = (i) => N[i].p, H = n(rig.hips), HD = n(body.head);
  const eyes = rig.map((r, i) => i).filter((i) => /eye/i.test(rig[i].name) && !/brow|lid|lash/i.test(rig[i].name));
  const eye = eyes.length ? eyes.reduce((a, i) => a.add(n(i)), V()).divideScalar(eyes.length) : V(0, HD.y + Math.min((crown - floor0 - HD.y) * 0.5, tall * 0.065), HD.z - tall * 0.05);
  const eyeOff = eye.clone().sub(HD);
  const kidDir = (i) => { // where the fingers point, and which side the thumb is on
    const kids = []; const dig = (k) => rig[k].kids.forEach((j) => { kids.push(j); dig(j); }); dig(i);
    const fing = kids.filter((k) => !/thumb/i.test(rig[k].name)), th = kids.filter((k) => /thumb/i.test(rig[k].name));
    const mean = (l) => l.reduce((a, k) => a.add(n(k)), V()).divideScalar(l.length).sub(n(i));
    return { along: fing.length ? mean(fing) : null, thumb: th.length ? mean(th) : null };
  };
  const arms = body.arms.map(([h, m, u]) => {
    const k = kidDir(h), along = (k.along || n(h).clone().sub(n(m))).normalize();
    const up = rig[u].up, collar = up >= 0 && /shoulder|clavicle|collar/i.test(rig[up].name) ? up : -1;
    return { h, m, u, collar, a: n(u).distanceTo(n(m)), b: n(m).distanceTo(n(h)), pole: V(0, 0, 1), handF: frame(along, k.thumb || V(0, 0, -1)), side: Math.sign(n(u).x) || 1 };
  });
  const legs = body.legs?.map(([h, m, u], k) => {
    const toe = rig[h].kids.find((j) => /toe|ball/i.test(rig[j].name));
    const half = Math.abs(n(u).x), x = (k ? 1 : -1) * clamp(Math.abs(n(h).x), half * 0.85, half * 1.35);
    return { h, m, u, a: n(u).distanceTo(n(m)), b: n(m).distanceTo(n(h)), pole: V(0, 0, -1), toe, ankle: n(h).y, x, z: n(h).z - H.z, len: toe !== undefined ? Math.hypot(n(toe).z - n(h).z, n(toe).x - n(h).x) : tall * 0.08 };
  });
  const leg = legs ? legs[0].a + legs[0].b : H.y * 0.95, torso = HD.distanceTo(H), size = leg / 0.88;

  /* ---------- what it's doing right now */
  let yaw = look, C = at0.clone(), lastC = null, vel = V(), moving = false, phase = 0, stride = 0, gait = 0, still = 0, floor = floor0;
  const spotOf = (l, c = C, y = yaw) => V(l.x, 0, l.z).applyQuaternion(yawQ(y)).add(c).setY(floor);
  const feet = legs?.map((l) => ({ p: spotOf(l), yaw, from: null, fromYaw: 0, t: 1, dur: 0.3, lift: 0, roll: 0 }));

  /** Bends a two-bone limb so its end lands on `to`, with the elbow or knee towards `pole`. */
  function reach(l, to, pole) {
    const up = B(l.u), mid = B(l.m), A = posOf(up), dir = to.clone().sub(A);
    const d = clamp(dir.length(), Math.abs(l.a - l.b) + 0.03 * l.a, (l.a + l.b) * 0.9985);
    if (dir.lengthSq() < 1e-10) dir.set(0, -1, 0); dir.normalize();
    const s = pole.clone().addScaledVector(dir, -pole.dot(dir)); if (s.lengthSq() < 1e-6) s.set(0, 0, 1); s.normalize();
    const x = (l.a * l.a - l.b * l.b + d * d) / (2 * d), h = Math.sqrt(Math.max(0, l.a * l.a - x * x));
    const M = A.clone().addScaledVector(dir, x).addScaledVector(s, h), E = A.clone().addScaledVector(dir, d);
    const turn = (i, from, to2, a, b) => frame(b.clone().sub(a), s).multiply(frame(to2.clone().sub(from), l.pole).invert()).multiply(N[i].q);
    setTurn(up, turn(l.u, n(l.u), n(l.m), A, M));
    const midQ = turn(l.m, n(l.m), n(l.h), M, E);
    setTurn(mid, midQ);
    return { M, E, midQ, axis: E.clone().sub(M).normalize() };
  }

  function step(dt, v, speed) {
    if (!feet) return;
    const vh = speed / size, walking = moving && vh > 0.12;
    gait += ((walking ? 1 : 0) - gait) * (1 - Math.exp(-dt * 7));
    if (walking) {
      const rate = (0.55 + 0.33 * Math.min(vh, 3.2)) / Math.sqrt(size); // steps come quicker the faster you go
      stride = speed / rate;
      phase = (phase + rate * dt) % 1;
    }
    still = walking || speed > 0.12 * size ? 0 : still + dt;
    // feet that ended up crossed or squeezed together get sorted out right away, small leftovers once you stand still
    const apart = feet[1].p.clone().sub(feet[0].p).dot(V(1, 0, 0).applyQuaternion(yawQ(yaw))) / (legs[1].x - legs[0].x);
    const fussy = apart < 0.6 || still > 0.5, farOff = (fussy ? 0.04 : 0.13) * leg, turned = fussy ? 0.2 : 0.6;
    feet.forEach((f, k) => {
      const l = legs[k], ph = (phase + k * 0.5) % 1, SW = 0.4, home = spotOf(l);
      if (walking && f.t >= 1 && ph < SW * 0.5) { f.from = f.p.clone(); f.fromYaw = f.yaw; f.t = ph / SW; f.walk = true; f.rollFrom = f.roll; }
      if (!walking && f.t >= 1 && feet[1 - k].t >= 1) {
        // standing: one foot at a time shuffles back under you
        const off = f.p.distanceTo(home), tw = Math.abs(near(f.yaw - yaw)), other = feet[1 - k], oo = other.p.distanceTo(spotOf(legs[1 - k]));
        if ((off > farOff || tw > turned) && (off >= oo * 0.98 || oo <= farOff)) { f.from = f.p.clone(); f.fromYaw = f.yaw; f.t = 0; f.walk = false; f.rollFrom = f.roll; f.dur = 0.34 * Math.sqrt(size); }
      }
      if (f.t < 1) {
        let to = home;
        if (f.walk && walking) {
          const rate = speed / Math.max(stride, 1e-4), left = (1 - f.t) * SW / rate;
          f.t = Math.max(f.t, Math.min(1, f.t + dt * rate / SW));
          to = home.clone().addScaledVector(v, left + (1 - SW) / rate * 0.5); // land ahead, so the body passes over it
        } else f.t = Math.min(1, f.t + dt / Math.max(0.16, f.dur));
        const e = ease(f.t);
        f.p.lerpVectors(f.from, to, e); f.p.y = floor;
        f.yaw = f.fromYaw + near(yaw - f.fromYaw) * e;
        const big = f.walk ? 1 : 0.6;
        f.lift = Math.sin(Math.PI * f.t) * leg * 0.075 * big * clamp(0.7 + vh * 0.35, 0.7, 1.7);
        f.roll = lerp(f.rollFrom, f.walk ? -0.3 : 0, ease(Math.min(1, f.t * 1.25))); // toes push off, then the heel leads
        if (f.t >= 1) { f.p.copy(to).setY(floor); f.lift = 0; }
      } else {
        f.lift = 0;
        // the heel comes up as the body leaves the foot behind
        const behind = walking ? home.clone().sub(f.p).dot(v.clone().normalize()) / Math.max(0.2 * leg, stride * 0.3) : 0;
        const want = walking ? clamp((behind - 0.25) / 0.75, 0, 1) * 0.62 : 0;
        f.roll += (want - f.roll) * (1 - Math.exp(-dt * 16));
      }
    });
  }

  /**
   * head: { p, q } where your eyes are. hands: [left, right], each { p, q } or null.
   * Everything is in the scene's own space.
   */
  function update(dt, head, hands) {
    // which way the body faces: it follows your head once you've really turned, or when you walk
    const hy = yawOf(head.q); // null when looking straight up or down
    if (hy !== null) {
      const d = near(hy - yaw);
      if (moving) yaw += d * (1 - Math.exp(-dt * 6));
      else if (Math.abs(d) > 0.55) yaw += (d - Math.sign(d) * 0.5) * (1 - Math.exp(-dt * 7));
    }
    const Y = yawQ(yaw), headAt = head.p.clone().sub(eyeOff.clone().applyQuaternion(head.q));
    const C0 = headAt.clone().sub(V(HD.x - H.x, 0, HD.z - H.z).applyQuaternion(Y)).setY(floor);
    if (!lastC || C0.distanceTo(lastC) > 1.5 * size) { // just arrived, or jumped: stand here
      const by = lastC ? C0.clone().sub(lastC) : null; C.copy(C0); vel.set(0, 0, 0);
      if (by) feet?.forEach((f) => { f.p.add(by); f.from?.add(by); });
    } else if (dt > 0) vel.lerp(C0.clone().sub(lastC).divideScalar(dt), 1 - Math.exp(-dt * 9));
    lastC = C0.clone();
    if (fresh) { fresh = false; feet?.forEach((f, k) => { f.p.copy(spotOf(legs[k])); f.yaw = yaw; f.t = 1; f.lift = f.roll = 0; f.from = null; }); }
    const speed = vel.length();
    moving = speed > (moving ? 0.14 : 0.3) * size;
    const lag = C0.distanceTo(C); // small leans keep the feet where they are; a real step takes them along
    if (moving) C.lerp(C0, 1 - Math.exp(-dt * 30)); else if (lag > 0.1 * leg) C.lerp(C0, 1 - Math.exp(-dt * 5));
    step(dt, vel, speed);

    /* body */
    writeNeutral();
    const cyc = phase * Math.PI * 2, bob = gait * leg * 0.016 * (1 - Math.cos(cyc * 2 + 0.9)), sway = gait * Math.sin(cyc + 0.6);
    root.position.copy(toParent(C.clone().add(rootOff.clone().applyQuaternion(Y)).setY(floor + rootOff.y)));
    root.quaternion.setFromAxisAngle(UP, yaw - rootLook); root.updateMatrixWorld(true);
    headAt.y -= bob * 0.8;
    const drop = Math.max(0, floor + HD.y - headAt.y), lean = C0.clone().sub(C).multiplyScalar(0.6).addScaledVector(vel, gait * 0.022); // you lean into a walk a little
    const fwd = V(0, 0, -1).applyQuaternion(Y), rt = V(1, 0, 0).applyQuaternion(Y);
    const hipAt = C0.clone().sub(lean).addScaledVector(fwd, -Math.min(drop * 0.4, torso * 0.55)).addScaledVector(rt, -sway * leg * 0.018);
    const across = Math.hypot(headAt.x - hipAt.x, headAt.z - hipAt.z);
    hipAt.y = clamp(headAt.y - Math.sqrt(Math.max(0.05 * torso * torso, torso * torso - across * across)), floor + leg * 0.22, floor + H.y);
    setPlace(hips, hipAt);
    const upN = HD.clone().sub(H).normalize().applyQuaternion(Y), tilt = Q().setFromUnitVectors(upN, headAt.clone().sub(hipAt).normalize());
    const twist = gait * 0.11 * Math.sin(cyc + 1.2);
    setTurn(hips, Q().slerp(tilt, 0.45).multiply(yawQ(yaw + twist)).multiply(N[rig.hips].q));
    if (body.spine.length) {
      // the rest of the back bends to bring the head where yours is, and the chest turns against the hips
      const chest = body.spine.slice(0, Math.max(1, body.spine.length - (body.neck >= 0 ? 1 : 0)));
      for (const i of chest) setTurn(B(i), yawQ(-twist * 1.9 / chest.length).multiply(turnOf(B(i))));
      for (let k = 0; k < 2; k++) for (const i of [chest[0], chest[chest.length - 1]]) {
        const b = B(i), p = posOf(b), a = posOf(B(body.head)).sub(p), c = headAt.clone().sub(p);
        setTurn(b, Q().slerp(Q().setFromUnitVectors(a.normalize(), c.normalize()), i === chest[0] ? 0.7 : 1).multiply(turnOf(b)));
      }
    }
    const want = head.q.clone().multiply(N[body.head].q);
    if (body.neck >= 0) { const nk = B(body.neck), straight = turnOf(nk).multiply(N[body.neck].q.clone().invert()).multiply(N[body.head].q); setTurn(nk, Q().slerp(want.clone().multiply(straight.invert()), 0.35).multiply(turnOf(nk))); }
    setTurn(B(body.head), want);

    /* arms */
    arms.forEach((l, k) => {
      const hnd = hands[k], sh = posOf(B(l.u)), swing = Math.sin(cyc + 1.2 + (k ? Math.PI : 0)) * gait;
      let to, q, low = 1;
      if (hnd) {
        to = hnd.p.clone(); low = clamp((floor + eye.y * 0.62 - to.y) / (eye.y * 0.12), 0, 1); // arms that hang down swing with the walk
        const F = frame(V(0, 0, -1).applyQuaternion(hnd.q), V(0, 1, 0).applyQuaternion(hnd.q));
        q = F.multiply(l.handF.clone().invert()).multiply(N[l.h].q);
      } else to = sh.clone().addScaledVector(rt, l.side * 0.1 * leg).addScaledVector(UP, -(l.a + l.b) * 0.96).addScaledVector(fwd, 0.05 * leg);
      to.addScaledVector(fwd, swing * low * leg * 0.17).addScaledVector(UP, Math.abs(swing) * low * leg * 0.025);
      bendArm(l, to, q, fwd, rt, UP);
    });

    legsAndFeet(fwd, rt, drop);
    return { speed, moving };
  }
  /** Puts a hand somewhere: the shoulder, elbow and wrist work out the rest. */
  function bendArm(l, to, q, fwd, rt, up) {
      const sh = posOf(B(l.u));
      if (l.collar >= 0) { // a far reach brings the shoulder along
        const c = B(l.collar), cp = posOf(c), far = clamp((to.distanceTo(sh) / (l.a + l.b) - 0.88) / 0.3, 0, 1);
        const lift = clamp((to.y - sh.y) / (l.a + l.b), 0, 1) * 0.3; // and so does lifting an arm up high
        if (far || lift) setTurn(c, Q().slerp(Q().setFromUnitVectors(sh.clone().sub(cp).normalize(), to.clone().sub(cp).normalize()), Math.max(far * 0.4, lift * 0.6)).multiply(turnOf(c)));
      }
      const pole = rt.clone().multiplyScalar(l.side * 0.45).addScaledVector(up, -0.75).addScaledVector(fwd, -0.55);
      const r = reach(l, to, pole);
      const plain = r.midQ.clone().multiply(N[l.m].q.clone().invert()).multiply(N[l.h].q);
      if (!q) { q = frame(r.axis, fwd).multiply(l.handF.clone().invert()).multiply(N[l.h].q); }
      // half of a wrist twist happens in the forearm, like a real arm
      const rel = q.clone().multiply(plain.clone().invert()); if (rel.w < 0) rel.set(-rel.x, -rel.y, -rel.z, -rel.w);
      const tw = near(2 * Math.atan2(rel.x * r.axis.x + rel.y * r.axis.y + rel.z * r.axis.z, rel.w));
      setTurn(B(l.m), Q().setFromAxisAngle(r.axis, clamp(tw, -2, 2) * 0.5).multiply(r.midQ));
      setTurn(B(l.h), q);
  }
  function legsAndFeet(fwd, rt, drop) {
    legs?.forEach((l, k) => {
      const f = feet[k], fq = yawQ(f.yaw), ff = V(0, 0, -1).applyQuaternion(fq), fr = V(1, 0, 0).applyQuaternion(fq);
      const roll = Q().setFromAxisAngle(fr, -f.roll);
      // rolling happens around the ball of the foot (or the heel when the toes come up)
      const to = f.p.clone(); to.y = floor + l.ankle + f.lift;
      if (f.roll > 0) to.addScaledVector(ff, l.len).add(ff.clone().multiplyScalar(-l.len).addScaledVector(UP, l.ankle).applyQuaternion(roll)).addScaledVector(UP, -l.ankle);
      const knee = ff.clone().multiplyScalar(0.6).add(fwd).addScaledVector(rt, (k ? 1 : -1) * (0.12 + Math.min(0.5, drop / leg)));
      reach(l, to, knee);
      setTurn(B(l.h), roll.clone().multiply(fq).multiply(N[l.h].q));
      if (l.toe !== undefined && f.roll > 0) setTurn(B(l.toe), fq.clone().multiply(N[l.toe].q)); // toes stay flat on the floor
    });
  }

  /* ---------- a locked pose: the body stays exactly as it was posed. Only the head follows yours,
     and an arm that was let go. */
  let lock = null, loose = [0, 0];
  const delta = (i) => turnOf(B(i)).multiply(N[i].q.clone().invert()); // how far a bone is turned from standing straight, facing -z
  const chestOf = () => (body.spine.length ? body.spine[Math.max(0, body.spine.length - (body.neck >= 0 ? 2 : 1))] : rig.hips);
  function still0() { writePose(rig, lock.bones); root.position.copy(lock.p); root.quaternion.copy(lock.q); root.updateMatrixWorld(true); }
  function lockTo(bones, p, q) {
    lock = { bones, p: p.clone(), q: q.clone() }; loose = [0, 0]; still0();
    C.copy(posOf(hips)).setY(floor); const y = yawOf(delta(chestOf())); if (y !== null) yaw = y;
  }
  function unlock(y) {
    if (!lock) return; lock = null; lastC = null; vel.set(0, 0, 0); moving = false; gait = 0; if (y !== null && y !== undefined) yaw = y;
    fresh = true;
  }
  let fresh = false;
  /** Where the locked character's eyes are and which way it looks. */
  function eyeSpot() { still0(); const t = delta(body.head); return { p: posOf(B(body.head)).add(eyeOff.clone().applyQuaternion(t)), yaw: yawOf(t) ?? yaw }; }
  /** free: [left, right], which arms were let go. */
  function hold(dt, head, hands, free) {
    still0();
    const hb = B(body.head), kept = turnOf(hb), want = head.q.clone().multiply(N[body.head].q);
    const far = kept.angleTo(want), MOST = 1.45; if (far > MOST) want.copy(kept.clone().slerp(want, MOST / far)); // no neck turns all the way around
    if (body.neck >= 0) { const nk = B(body.neck); setTurn(nk, Q().slerp(want.clone().multiply(kept.invert()), 0.35).multiply(turnOf(nk))); }
    setTurn(hb, want);
    const D = delta(chestOf()), fwd = V(0, 0, -1).applyQuaternion(D), rt = V(1, 0, 0).applyQuaternion(D), up = V(0, 1, 0).applyQuaternion(D);
    arms.forEach((l, k) => {
      const go = free[k] && hands[k] ? 1 : 0;
      loose[k] = clamp(loose[k] + (go ? 1 : -1) * dt / 0.3, 0, 1);
      if (go) lock['h' + k] = hands[k]; const hnd = hands[k] || lock['h' + k];
      if (!loose[k] || !hnd) return;
      const list = [l.collar, l.u, l.m, l.h].filter((i) => i >= 0), was = list.map((i) => B(i).quaternion.clone());
      const F = frame(V(0, 0, -1).applyQuaternion(hnd.q), V(0, 1, 0).applyQuaternion(hnd.q));
      bendArm(l, hnd.p.clone(), F.multiply(l.handF.clone().invert()).multiply(N[l.h].q), fwd, rt, up);
      const e = ease(loose[k]); if (e < 1) list.forEach((i, j) => { B(i).quaternion.copy(was[j].slerp(B(i).quaternion.clone(), e)); });
      B(list[0]).updateMatrixWorld(true);
    });
  }
  function writeNeutral() { rig.forEach(({ bone }, i) => { bone.quaternion.copy(N[i].l); bone.position.copy(N[i].lp); }); }
  const toParent = (p) => (root.parent ? root.parent.worldToLocal(p) : p);

  return {
    body, update, hold, lockTo, unlock, eyeSpot, get locked() { return !!lock; }, tall, eye: eye.y, leg, size, head: B(body.head), full: !!legs,
    /** Where its eyes are and which way it looks, for putting you in there. */
    get start() { return { p: eye.clone().applyQuaternion(yawQ(look)).add(at0), yaw: look, floor: floor0 }; },
    get at() { return { p: C.clone(), yaw }; },
    get feet() { return feet?.map((f) => ({ p: f.p.clone(), lift: f.lift, t: f.t })); },
  };
}
