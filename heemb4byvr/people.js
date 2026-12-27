// heemb4by VR – the friends in your session: where their heads and hands are, and the characters they're inside.
// Everything about one person fits in one small packet, 20 times a second. In between, movement is smoothed.
import * as THREE from 'three';

export const COLORS = ['#1d9be6', '#ff7a3d', '#39b54a'];
const V = () => new THREE.Vector3(), Q = () => new THREE.Quaternion();
const q16 = (v, o, q) => { v.setInt16(o, q.x * 32767); v.setInt16(o + 2, q.y * 32767); v.setInt16(o + 4, q.z * 32767); v.setInt16(o + 6, q.w * 32767); return o + 8; };
const f3 = (v, o, p) => { v.setFloat32(o, p.x); v.setFloat32(o + 4, p.y); v.setFloat32(o + 8, p.z); return o + 12; };
const rq = (v, o) => Q().set(v.getInt16(o), v.getInt16(o + 2), v.getInt16(o + 4), v.getInt16(o + 6)).normalize();
const r3 = (v, o) => new THREE.Vector3(v.getFloat32(o), v.getFloat32(o + 4), v.getFloat32(o + 8));

let count = 0;
/** me: { head: {p, q}, hands: [ {p, q} | null, … ], k, m (the character you're in), mouth, hold } */
export function packMe(seat, me) {
  const id = new TextEncoder().encode(me.m?.id || ''), hold = new TextEncoder().encode(me.hold || ''), rig = me.m?.rig, full = !!rig && count % 12 === 0;
  const buf = new ArrayBuffer(4 + 1 + 24 + 48 + 2 + id.length + hold.length + (rig ? 4 + 2 + 20 + 12 + rig.length * (full ? 20 : 8) : 0)), v = new DataView(buf);
  v.setUint8(0, 3); v.setUint8(1, seat); v.setUint16(2, count++ & 65535);
  v.setUint8(4, (me.hands[0] ? 1 : 0) | (me.hands[1] ? 2 : 0) | (full ? 4 : 0) | (me.flat ? 8 : 0));
  let o = f3(v, 5, me.head.p); o = q16(v, o, me.head.q); v.setFloat32(o, me.k); o += 4;
  for (const h of me.hands) if (h) { o = f3(v, o, h.p); o = q16(v, o, h.q); }
  v.setUint8(o++, id.length); new Uint8Array(buf).set(id, o); o += id.length;
  v.setUint8(o++, hold.length); new Uint8Array(buf).set(hold, o); o += hold.length;
  if (rig) {
    for (const k of ['o', 'w', 'r', 't']) v.setUint8(o++, Math.round(Math.max(0, Math.min(1, me.mouth?.[k] || 0)) * 255));
    v.setUint16(o, rig.length); o += 2;
    o = f3(v, o, me.m.root.position); o = q16(v, o, me.m.root.quaternion); o = f3(v, o, rig[rig.hips].bone.position);
    for (const { bone } of rig) { o = q16(v, o, bone.quaternion); if (full) o = f3(v, o, bone.position); }
  }
  return buf.slice(0, o);
}
function unpackMe(buf) {
  const v = new DataView(buf), flags = v.getUint8(4), text = (o, n) => new TextDecoder().decode(new Uint8Array(buf, o, n));
  const s = { n: v.getUint16(2), flat: !!(flags & 8), p: r3(v, 5), q: rq(v, 17), k: v.getFloat32(25), hands: [null, null] };
  let o = 29;
  for (let i = 0; i < 2; i++) if (flags & (1 << i)) { s.hands[i] = { p: r3(v, o), q: rq(v, o + 12) }; o += 20; }
  let n = v.getUint8(o++); s.id = text(o, n); o += n; n = v.getUint8(o++); s.hold = text(o, n); o += n;
  if (s.id && o < buf.byteLength) {
    s.mouth = { o: v.getUint8(o) / 255, w: v.getUint8(o + 1) / 255, r: v.getUint8(o + 2) / 255, t: v.getUint8(o + 3) / 255 };
    const len = v.getUint16(o + 4), full = !!(flags & 4); o += 6;
    s.rp = r3(v, o); s.rq = rq(v, o + 12); s.hip = r3(v, o + 20); o += 32; s.bones = [];
    if (full) s.places = [];
    for (let i = 0; i < len; i++) { s.bones.push(rq(v, o)); o += 8; if (full) { s.places.push(r3(v, o)); o += 12; } }
  }
  return s;
}

/** app: { model(id), ride(id, who), talk(m, mouth), name(who) } */
export function createPeople(app) {
  const group = new THREE.Group(), all = new Map(); group.name = 'friends';
  function make(who) {
    const color = COLORS[who] || '#8a63ff', skin = new THREE.MeshStandardMaterial({ color, roughness: 0.5 }), dark = new THREE.MeshStandardMaterial({ color: '#12202e', roughness: 0.25 });
    const box = new THREE.Group(), head = new THREE.Group();
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.115, 20, 14), skin); ball.scale.set(0.92, 1.15, 1); ball.position.set(0, -0.02, 0.07);
    const visor = new THREE.Mesh(new THREE.CapsuleGeometry(0.052, 0.09, 6, 14), dark); visor.rotation.z = Math.PI / 2; visor.position.set(0, 0.005, -0.035);
    head.add(ball, visor);
    const hands = [0, 1].map(() => { const h = new THREE.Mesh(new THREE.CapsuleGeometry(0.032, 0.055, 6, 12), skin); h.geometry.rotateX(Math.PI / 2); return h; });
    const c = document.createElement('canvas'); c.width = 384; c.height = 96;
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, toneMapped: false, fog: false, depthWrite: false })); tag.scale.set(0.36, 0.09, 1);
    box.add(head, ...hands, tag); box.visible = false; group.add(box);
    return { box, head, hands, tag, c, tex, name: '', to: null, fresh: true, m: null };
  }
  function label(x, name, who) {
    if (x.name === name) return; x.name = name;
    const g = x.c.getContext('2d'); g.clearRect(0, 0, 384, 96); g.font = '700 46px Hind, "Segoe UI", sans-serif';
    const w = Math.min(380, g.measureText(name).width + 60);
    g.fillStyle = COLORS[who] || '#8a63ff'; g.beginPath(); g.roundRect(192 - w / 2, 8, w, 80, 40); g.fill();
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(name, 192, 51, w - 30); x.tex.needsUpdate = true;
  }
  const drop = (x) => { group.remove(x.box); x.box.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); x.tex.dispose(); };
  return {
    group,
    got(who, buf) {
      let s; try { if (new DataView(buf).getUint8(0) !== 3) return; s = unpackMe(buf); } catch { return; }
      let x = all.get(who); if (!x) all.set(who, (x = make(who)));
      if (x.to && ((s.n - x.to.n) & 65535) > 32768) return; // an old one that took the long way
      x.to = s; if (s.places) x.places = s.places;
      app.ride(s.id, who);
    },
    gone(who) { const x = all.get(who); if (x) { drop(x); all.delete(who); } },
    holds: (id) => { for (const [who, x] of all) if (id && x.to?.hold === id) return who; return null; },
    clear() { for (const x of all.values()) drop(x); all.clear(); },
    tick(dt, eye) {
      const a = 1 - Math.exp(-dt * 16);
      for (const [who, x] of all) {
        const s = x.to; if (!s) continue;
        const jump = x.fresh || x.head.position.distanceTo(s.p) > 3 * s.k; x.fresh = false;
        const f = jump ? 1 : a;
        x.head.position.lerp(s.p, f); x.head.quaternion.slerp(s.q, f); x.head.scale.setScalar(s.k);
        x.hands.forEach((h, i) => { const t = s.hands[i]; const was = h.visible; h.visible = !!t && !s.id; if (t) { h.position.lerp(t.p, was ? f : 1); h.quaternion.slerp(t.q, was ? f : 1); h.scale.setScalar(s.k); } });
        const m = s.id ? app.model(s.id, who) : null, inside = m?.rider === who;
        x.head.visible = !inside; x.box.visible = true; label(x, app.name(who), who);
        if (inside && m.rig && s.bones?.length === m.rig.length) {
          const g = x.m === m ? f : 1; x.m = m;
          m.face?.rest(); m.root.position.lerp(s.rp, g); m.root.quaternion.slerp(s.rq, g);
          m.rig.forEach(({ bone }, i) => { bone.quaternion.slerp(s.bones[i], g); if (x.places && i !== m.rig.hips) bone.position.copy(x.places[i]); });
          m.rig[m.rig.hips].bone.position.lerp(s.hip, g);
          app.talk(m, s.mouth);
        } else if (!inside) x.m = null;
        x.tag.position.copy(x.head.position); x.tag.position.y += 0.27 * s.k;
        const d = eye ? Math.max(1, x.tag.position.distanceTo(eye) / 3) : 1; x.tag.scale.set(0.36 * d, 0.09 * d, 1);
      }
    },
  };
}
