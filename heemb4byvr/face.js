// heemb4by VR – the mouth of an imported character. It uses what the character came with:
// face shapes (Oculus visemes, ARKit, VRM and plain "mouth open" ones) or a jaw bone.
// A character with neither has no moving mouth; its lines simply play as a voiceover.
import * as THREE from 'three';

const plain = (s) => s.replace(/^.*[.:|]/, '').toLowerCase().replace(/[^a-z0-9\u3040-\u30ff]/g, '');
const mix = Math.max;
/* Every set of shapes gets its own recipe. v: { o: open, w: wide, r: round, t: teeth } */
const SETS = [
  { need: ['visemeaa', 'visemeo'], of: {
    visemeaa: (v) => v.o * (1 - 0.8 * mix(v.w, v.r)), visemee: (v) => v.w * v.o * 0.9, visemei: (v) => v.w * 0.7 * (1 - v.o * 0.5),
    visemeo: (v) => v.r * v.o, visemeu: (v) => v.r * 0.85 * (1 - v.o * 0.7), visemess: (v) => v.t * 0.8, jawopen: (v) => v.o * 0.3 } },
  { need: ['vaa', 'voh'], of: { // VRChat
    vaa: (v) => v.o * (1 - 0.8 * mix(v.w, v.r)), ve: (v) => v.w * v.o * 0.9, vih: (v) => v.w * 0.7 * (1 - v.o * 0.5), voh: (v) => v.r * v.o, vou: (v) => v.r * 0.85 * (1 - v.o * 0.7), vss: (v) => v.t * 0.8 } },
  { need: ['jawopen'], of: { // ARKit
    jawopen: (v) => v.o * 0.6, mouthfunnel: (v) => v.r * 0.5, mouthpucker: (v) => v.r * 0.45 * (1 - v.o * 0.5),
    mouthstretchleft: (v) => v.w * 0.4 + v.t * 0.3, mouthstretchright: (v) => v.w * 0.4 + v.t * 0.3, mouthstretchl: (v) => v.w * 0.4 + v.t * 0.3, mouthstretchr: (v) => v.w * 0.4 + v.t * 0.3,
    mouthlowerdownleft: (v) => v.w * 0.25 + v.t * 0.4, mouthlowerdownright: (v) => v.w * 0.25 + v.t * 0.4, mouthlowerdownl: (v) => v.w * 0.25 + v.t * 0.4, mouthlowerdownr: (v) => v.w * 0.25 + v.t * 0.4 } },
  ...[['fclmtha', 'fclmthi', 'fclmthu', 'fclmthe', 'fclmtho'], ['mtha', 'mthi', 'mthu', 'mthe', 'mtho'], ['aa', 'ih', 'ou', 'ee', 'oh'], ['a', 'i', 'u', 'e', 'o'], ['あ', 'い', 'う', 'え', 'お']].map(([a, i, u, e, o]) => ({ need: [a, i, u, o], of: { // VRM, anime characters
    [a]: (v) => v.o * (1 - 0.8 * mix(v.w, v.r)), [i]: (v) => mix(v.w * 0.7 * (1 - v.o * 0.5), v.t * 0.5), [e]: (v) => v.w * v.o * 0.8, [o]: (v) => v.r * v.o, [u]: (v) => v.r * 0.85 * (1 - v.o * 0.7) } })),
];
const OPEN = /^(mouth|jaw|lips?)(open|down|drop|lower)|^open(mouth|jaw)|^(mouth|jaw)?ah?$|^talk/;

/** Finds the mouth of a character. null: it has none that can move. */
export function findFace(m) {
  const morphs = [];
  let jaw = null, skin = null;
  m.inner.traverse((o) => {
    if (o.morphTargetDictionary && o.morphTargetInfluences) {
      const names = new Map(Object.entries(o.morphTargetDictionary).map(([k, i]) => [plain(k), i]));
      const set = SETS.find((s) => s.need.every((k) => names.has(k)));
      let use = set && Object.entries(set.of).filter(([k]) => names.has(k)).map(([k, f]) => [names.get(k), f]);
      if (!use) { const k = [...names.keys()].find((n) => OPEN.test(n)); if (k) use = [[names.get(k), (v) => v.o * 0.8]]; }
      if (use?.length) morphs.push({ on: o.morphTargetInfluences, use, was: use.map(([i]) => o.morphTargetInfluences[i]) });
    }
    if (o.isBone && !jaw && /jaw(?!.*(end|nub|tip))/i.test(o.name) && !/upper/i.test(o.name)) jaw = o;
    if (o.isSkinnedMesh && !skin) skin = o;
  });
  if (morphs.length) {
    let used = false;
    return {
      kind: 'shapes',
      set(v) { used = true; for (const f of morphs) for (const [i, how] of f.use) f.on[i] = Math.max(0, Math.min(1, how(v))); },
      rest() { if (used) for (const f of morphs) f.use.forEach(([i], k) => { f.on[i] = f.was[k]; }); used = false; },
    };
  }
  if (!jaw || !m.rig) return null;
  // the jaw turns around the line between the ears, wherever the file's own axes point
  let holder = null; m.inner.traverse((o) => { if (o.isSkinnedMesh && o.skeleton.bones.includes(jaw)) holder ||= o; });
  const bones = holder?.skeleton.bones, stand = (b) => { const i = bones ? bones.indexOf(b) : -1; return i < 0 ? null : holder.skeleton.boneInverses[i].clone().invert(); };
  const side = (re) => m.rig.find((r) => re.test(r.name) && /arm|hand|eye|leg/i.test(r.name) && stand(r.bone))?.bone;
  const l = side(/left|(^|[_:.\s-])l([_.\s-]|$)/i), r = side(/right|(^|[_:.\s-])r([_.\s-]|$)/i), up = stand(jaw.parent);
  if (!l || !r || !up) return null;
  const P = (x) => new THREE.Vector3().setFromMatrixPosition(x), q = new THREE.Quaternion();
  up.decompose(new THREE.Vector3(), q, new THREE.Vector3());
  const axis = P(stand(r)).sub(P(stand(l))).normalize().applyQuaternion(q.invert());
  let base = null, put = null;
  const same = (a, b) => Math.abs(a.dot(b)) > 1 - 1e-9;
  return {
    kind: 'jaw',
    set(v) {
      if (!put || !same(jaw.quaternion, put)) base = jaw.quaternion.clone(); // it was posed in the meantime
      jaw.quaternion.setFromAxisAngle(axis, -(v.o * 0.36 + v.r * 0.05 + v.w * 0.03)).multiply(base); put = jaw.quaternion.clone();
    },
    rest() { if (put && same(jaw.quaternion, put)) jaw.quaternion.copy(base); put = null; },
  };
}
