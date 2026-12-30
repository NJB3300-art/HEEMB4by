// heemb4by VR – changing the color of a model, all of it or one part of it.
// The files a model came with are never changed: the color is laid over the material while it's drawn,
// so the shading and texture details can stay and the first colors can always come back.
import * as THREE from 'three';

const LUM = [0.2126, 0.7152, 0.0722];
const lum = (c) => c.r * LUM[0] + c.g * LUM[1] + c.b * LUM[2];
const tiny = document.createElement('canvas'); tiny.width = tiny.height = 32;
const tg = tiny.getContext('2d', { willReadFrequently: true });

/** The average color of a texture (in linear light), leaving out empty parts. null: can't be read. */
function average(tex) {
  tex = tex?.userData?.soft || tex; // (near.js) the light version of a picture that is sharp right now
  const im = tex?.image;
  try {
    let px;
    if (im?.data && im.width) { // raw pixels
      if (!(im.data instanceof Uint8Array || im.data instanceof Uint8ClampedArray) || im.data.length !== im.width * im.height * 4) return null;
      px = im.data;
    } else {
      if (!im || !(im.naturalWidth || im.width)) return null;
      tg.clearRect(0, 0, 32, 32); tg.drawImage(im, 0, 0, 32, 32);
      px = tg.getImageData(0, 0, 32, 32).data;
    }
    const sum = new THREE.Color(0, 0, 0), c = new THREE.Color(), step = Math.max(1, Math.floor(px.length / 4 / 2048)) * 4;
    let n = 0;
    for (let i = 0; i < px.length; i += step) {
      if (px[i + 3] < 16 || px[i] + px[i + 1] + px[i + 2] < 12) continue; // unused corners of the picture are often black
      c.setRGB(px[i] / 255, px[i + 1] / 255, px[i + 2] / 255, THREE.SRGBColorSpace); sum.add(c); n++;
    }
    return n ? sum.multiplyScalar(1 / n) : new THREE.Color(0.004, 0.004, 0.004);
  } catch { return null; }
}

const tidy = (s) => (s || '').replace(/[_.:|-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\b(mat|mtl|material|lambert|phong|blinn|default|geo|sg)\s?\d*\b/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, 26);

/** The separately colored parts of a model, always in the same order for the same file. */
export function partsOf(m) {
  if (m.parts) return m.parts;
  const seen = new Map();
  m.inner.traverse((o) => {
    for (const mat of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) {
      if (!mat || seen.has(mat) || !mat.color) continue;
      seen.set(mat, { mat, name: tidy(mat.name) || tidy(o.name), detail: !!mat.map || !!mat.vertexColors });
    }
  });
  return (m.parts = [...seen.values()]);
}
/** What a part looks like without any paint. */
function look(p) {
  if (p.own) return p.own;
  const t = p.mat.map ? average(p.mat.map) : null, c = p.mat.color.clone();
  if (t) c.multiply(t); else if (p.detail) c.multiplyScalar(0.4);
  const own = { hex: '#' + c.clone().getHexString(), lum: Math.max(0.004, lum(c)) };
  if (t || !p.mat.map) p.own = own; // a picture that is still loading gets measured again
  return own;
}
export const ownColor = (p) => look(p).hex;

/** Puts the painting code into a material. It does nothing until it's given a color. */
function ready(p) {
  if (p.u) return p.u;
  const u = (p.u = { pntColor: { value: new THREE.Color() }, pntAmount: { value: 0 }, pntKeep: { value: 1 }, pntMean: { value: 1 }, pntShade: { value: 1 } });
  const { mat } = p, before = mat.onBeforeCompile, key = mat.customProgramCacheKey();
  mat.onBeforeCompile = function (s, r) {
    before?.call(this, s, r);
    Object.assign(s.uniforms, u);
    s.fragmentShader = s.fragmentShader
      .replace('void main() {', 'uniform vec3 pntColor;\nuniform float pntAmount, pntKeep, pntMean, pntShade;\nconst vec3 pntL = vec3(0.2126, 0.7152, 0.0722);\nvoid main() {')
      .replace('#include <color_fragment>', '#include <color_fragment>\n{ float s = mix(1.0, clamp(dot(diffuseColor.rgb, pntL) / pntMean, 0.0, 2.0) * pntShade, pntKeep);\n  vec3 c = pntColor * s; float top = max(1.0, max(c.r, max(c.g, c.b)));\n  c = mix(vec3(1.0), c / top, 0.7 + 0.3 / top); // the lightest spots get paler, never another color\n  diffuseColor.rgb = mix(diffuseColor.rgb, c, pntAmount); }')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance = mix(totalEmissiveRadiance, pntColor * dot(totalEmissiveRadiance, pntL), pntAmount);');
  };
  mat.customProgramCacheKey = () => key + '|paint';
  mat.needsUpdate = true;
  return u;
}

/** Shows m.paint on the model: part number -> { c: color, a: strength, k: keep the details, s: how light this part is next to the others }. */
export function showPaint(m) {
  partsOf(m).forEach((p, i) => {
    const e = m.paint?.[i];
    if (!e && !p.u) return;
    const u = ready(p);
    u.pntAmount.value = e ? e.a : 0;
    if (!e) return;
    u.pntColor.value.set(e.c); u.pntKeep.value = e.k ? 1 : 0; u.pntMean.value = look(p).lum; u.pntShade.value = e.s;
  });
}
/** Paints one part, or every part with 'all'. Then darker parts stay a bit darker, so the model keeps its shapes. */
export function paintPart(m, which, change) {
  const parts = partsOf(m), all = which === 'all', top = all ? Math.max(...parts.map((p) => look(p).lum)) : 1;
  parts.forEach((p, i) => {
    if (!all && i !== which) return;
    const was = m.paint[i] || { c: look(p).hex, a: 1, k: true };
    m.paint[i] = { ...was, ...change, s: all ? Math.round(Math.max(0.3, Math.sqrt(look(p).lum / top)) * 1000) / 1000 : 1 };
  });
  showPaint(m);
}
/** Which part a ray hit. */
export function partHit(m, hit) {
  const mat = Array.isArray(hit.object.material) ? hit.object.material[hit.face?.materialIndex ?? 0] : hit.object.material;
  const i = partsOf(m).findIndex((p) => p.mat === mat);
  return i < 0 ? null : i;
}
