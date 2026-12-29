// heemb4by VR – shows the normal app's own panels (Brush, Layers, 3D scene, Timeline, pop-ups)
// on the menu in your hand. It reads the real buttons and sliders and presses the real ones,
// so every setting works the same in VR and new settings turn up here by themselves.
const L = 40, R = 958;                       // left and right edge of the content, in menu pixels
/** The words in an element, with spaces between its parts; skips icons and the phone-size short labels. */
const words = (e) => (!e ? '' : e.nodeType === 3 ? e.data : e.nodeType === 1 && e.tagName !== 'svg' && !e.classList.contains('short') ? [...e.childNodes].map(words).join(' ') : '');
const text = (e) => words(e).replace(/\s+/g, ' ').trim();
const fire = (e, type) => e.dispatchEvent(new Event(type, { bubbles: true }));

export function createPanel({ g, font, rr, gel, addHit, hover, colorBox }) {
  let items = [], height = 0, dirty = true, roots = [], n = 0, pen = null;
  const watch = new MutationObserver(() => { dirty = true; });
  const scroll = new Map();
  let key = '', jumpTo = null, turn = 0; // turn: a new number each time something changed, so no change is ever missed

  function show(k, els) {
    if (k === key && els.length === roots.length && els.every((e, i) => e === roots[i])) return;
    key = k; roots = els; dirty = true;
    watch.disconnect();
    for (const e of els) watch.observe(e, { subtree: true, childList: true, characterData: true, attributes: true });
  }
  function hide() { watch.disconnect(); roots = []; key = ''; items = []; }

  /* ---------- reading a panel and laying it out */
  const put = (it) => { it.id = `p${n++}`; items.push(it); return it; };
  function newLine() { if (pen.x > L) { pen.x = L; pen.y += pen.h + 12; } pen.h = 0; }
  function inline(it, w, h) {
    w = Math.min(w, R - L);
    if (pen.x > L && pen.x + w > R) newLine();
    put({ ...it, x: pen.x, y: pen.y, w, h });
    pen.x += w + 12; pen.h = Math.max(pen.h, h);
  }
  function block(it, h, gap = 12) { newLine(); put({ ...it, x: L, y: pen.y, w: R - L, h }); pen.y += h + gap; }
  function wrap(str, px, w) {
    font(px, 500);
    const out = []; let line = '';
    for (const word of str.split(' ')) { const t = line ? line + ' ' + word : word; if (line && g.measureText(t).width > w) { out.push(line); line = word; } else line = t; }
    if (line) out.push(line);
    return out;
  }
  const hiddenEl = (e) => e.hidden || e.style?.display === 'none' || e.classList?.contains('sr') || e.classList?.contains('sep') || e.classList?.contains('drop-hint');
  const label = (b) => text(b) || (b.getAttribute('aria-label') || b.title || '').replace(/\s*\([^)]*\)$/, '');
  const pressedNow = (b) => b.getAttribute('aria-pressed') === 'true' || b.getAttribute('aria-selected') === 'true';
  function button(b) {
    const t = text(b), icon = !t && b.querySelector('svg');
    return { kind: 'button', el: b, t: icon ? '' : t || label(b), svg: icon, on: pressedNow(b), lime: b.classList.contains('primary'), off: b.disabled };
  }
  function widthOf(it) { if (it.svg) return 76; font(30); return Math.max(76, g.measureText(it.t).width + 52); }

  function walk(e) {
    if (e.nodeType === 3) { const t = text(e); if (t) { font(28, 500); inline({ kind: 'word', t }, g.measureText(t).width + 4, 64); } return; }
    if (e.nodeType !== 1 || hiddenEl(e)) return;
    const tag = e.tagName;
    if (tag === 'svg' || tag === 'OPTION') return;
    if (e.querySelector(':scope > input[type=file]') || (tag === 'INPUT' && e.type === 'file')) return; // files are picked outside VR
    if (e.classList.contains('cw')) { block({ kind: 'color', hex: e.querySelector('.cw-hex') }, 220); return; }
    if (e.classList.contains('bgrid')) { // brushes: a grid of samples
      newLine();
      const w = (R - L - 36) / 4;
      [...e.children].forEach((b, i) => put({ kind: 'brush', el: b, img: b.querySelector('canvas,img'), t: text(b), on: pressedNow(b), dark: b.classList.contains('dark'), x: L + (i % 4) * (w + 12), y: pen.y + Math.floor(i / 4) * 142, w, h: 130 }));
      pen.y += Math.ceil(e.children.length / 4) * 142;
      return;
    }
    if (tag === 'H2' || tag === 'H3') { newLine(); pen.y += 10; block({ kind: 'head', t: text(e) }, 46, 8); return; }
    if (tag === 'P') {
      let t = text(e);
      if (!t || /^Shortcuts|hold Shift|^Move around the 3D scene/.test(t)) return;
      if (/^Drag the handles/.test(t)) t = 'Point at a handle, hold the trigger and drag. Or hold a grip to move and turn it, both grips to resize it.';
      const lines = wrap(t, 27, R - L);
      block({ kind: 'note', lines }, lines.length * 34);
      return;
    }
    if (tag === 'DETAILS') {
      const s = e.querySelector(':scope > summary'), dot = s.querySelector('.dot');
      block({ kind: 'button', el: s, wide: true, t: `${e.open ? '▾' : '▸'}  ${text(s)}`, dot: dot?.style.background }, 68);
      if (e.open) for (const c of e.childNodes) if (c !== s) walk(c);
      newLine();
      return;
    }
    if (tag === 'LI') { // a list row: name in the middle, small buttons around it
      newLine();
      const kids = [...e.children].filter((c) => c.tagName === 'BUTTON');
      const small = kids.map((k) => (k.classList.contains('nm') ? 0 : widthOf(button(k))));
      const free = R - L - small.reduce((a, b) => a + b, 0) - 8 * (kids.length - 1);
      let x = L;
      kids.forEach((k, i) => { const w = small[i] || free; const it = button(k); if (!small[i]) { it.on = e.classList.contains('sel'); it.dot = k.querySelector('.dot')?.style.background; } put({ ...it, x, y: pen.y, w, h: 68 }); x += w + 8; });
      pen.y += 80;
      return;
    }
    const range = tag === 'DIV' && e.classList.contains('field') ? e.querySelector('input[type=range]') : null;
    if (range) { block({ kind: 'slider', el: range, out: e.querySelector('output'), t: text(e.querySelector('label')) }, 84, 8); return; }
    if (tag === 'DIV' && e.classList.contains('field') && e.querySelector('select')) { block({ kind: 'select', el: e.querySelector('select'), t: text(e.querySelector('.hd')) }, 68); return; }
    if (tag === 'LABEL') {
      const c = e.querySelector('input[type=checkbox]'), s = e.querySelector('select');
      if (c) { const it = { kind: 'check', el: c, t: text(e) }; font(30, 500); const w = g.measureText(it.t).width + 90; if (w > 460) block(it, 64); else inline(it, w, 64); return; }
      if (s) { inline({ kind: 'select', el: s, t: [...e.childNodes].filter((x) => x.nodeType === 3).map(text).join(' ') }, 400, 68); return; }
    }
    if (tag === 'SELECT') { inline({ kind: 'select', el: e, t: '' }, 520, 68); return; }
    if (tag === 'INPUT' || tag === 'TEXTAREA') { if (!['range', 'checkbox', 'color'].includes(e.type)) block({ kind: 'field', el: e }, 72); return; }
    if (tag === 'IMG' || tag === 'VIDEO') { // the finished picture or video
      const w = e.videoWidth || e.naturalWidth || 16, h = e.videoHeight || e.naturalHeight || 9;
      if (w === 16) e.addEventListener(tag === 'IMG' ? 'load' : 'loadeddata', () => { dirty = true; }, { once: true });
      block({ kind: 'image', img: e, iw: w, ih: h }, Math.min(620, (R - L) * h / w + 16));
      return;
    }
    if (tag === 'CANVAS') { block({ kind: 'image', img: e }, 170); return; }
    if (tag === 'BUTTON') {
      const pic = e.querySelector('canvas,img,.pthumb'); // frames and projects: a small picture with its name
      if (pic) {
        const wide = !!e.closest('.pgrid'), cast = !!e.closest('.cast'), im = pic.tagName === 'DIV' ? null : pic;
        if (im?.tagName === 'IMG' && !im.complete) im.addEventListener('load', () => { dirty = true; }, { once: true });
        inline({ kind: 'brush', el: e, img: im, iw: im?.naturalWidth, ih: im?.naturalHeight, t: text(e), on: pressedNow(e) || e.classList.contains('cur') }, wide ? 380 : cast ? 224 : 210, wide ? 250 : cast ? 330 : 160);
        return;
      }
      if (e.classList.contains('sw')) { inline({ kind: 'swatch', el: e, color: e.style.background, on: pressedNow(e) }, 64, 64); return; }
      const it = button(e); inline(it, widthOf(it), 68); return;
    }
    const group = e.classList.contains('row') || tag === 'DIV' || tag === 'SECTION' || tag === 'UL';
    if (group) newLine();
    for (const c of e.childNodes) walk(c);
    if (group) newLine();
  }
  function layout() {
    dirty = false; items = []; n = 0; pen = { x: L, y: 0, h: 0 };
    for (const r of roots) walk(r);
    newLine();
    height = pen.y + 20;
  }

  /* ---------- painting it */
  const paths = new Map();
  function icon(svg, cx, cy, size, color) {
    g.save(); g.translate(cx - size / 2, cy - size / 2); g.scale(size / 24, size / 24);
    g.strokeStyle = g.fillStyle = color; g.lineWidth = 2.2; g.lineCap = g.lineJoin = 'round';
    const solid = svg.getAttribute('fill') === 'currentColor';
    for (const s of svg.querySelectorAll('path,circle,rect')) {
      const k = s.outerHTML; let p = paths.get(k);
      if (!p) {
        const v = (a) => +s.getAttribute(a) || 0;
        p = new Path2D(s.tagName === 'path' ? s.getAttribute('d') : undefined);
        if (s.tagName === 'circle') p.arc(v('cx'), v('cy'), v('r'), 0, 7);
        if (s.tagName === 'rect') p.roundRect(v('x'), v('y'), v('width'), v('height'), v('rx'));
        paths.set(k, p);
      }
      solid ? g.fill(p) : g.stroke(p);
    }
    g.restore();
  }
  const ink = '#0a3d66';
  function left(t, x, y, w, px = 30, weight = 500) { font(px, weight); g.fillStyle = ink; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(t, x, y, w); }

  function draw(top, bottom) {
    if (dirty) layout();
    if (jumpTo) { const it = items.find((i) => i.kind === 'head' && i.t === jumpTo); if (it) scroll.set(key, it.y); jumpTo = null; }
    const max = Math.max(0, height - (bottom - top)), at = Math.min(max, scroll.get(key) || 0);
    scroll.set(key, at);
    // empty space: drag to scroll
    let grabY = null, grabAt = 0;
    addHit({ id: 'pscroll', x: 0, y: top, w: 980, h: bottom - top, drag: true, quiet: true, fn: (x, y, first) => { if (first) { grabY = y; grabAt = scroll.get(key) || 0; panel.drag = { grabY, grabAt }; } else if (panel.drag) scroll.set(key, Math.max(0, Math.min(max, panel.drag.grabAt + panel.drag.grabY - y))); } });
    g.save(); g.beginPath(); g.rect(0, top, 1024, bottom - top); g.clip();
    for (const it of items) {
      const y = it.y + top - at, { x, w, h, id } = it;
      if (y > bottom || y + h < top) continue;
      const mid = y + h / 2, hot = hover() === id;
      const hit = (o) => { const y0 = Math.max(top, y), y1 = Math.min(bottom, y + h); if (y1 - y0 > 12) addHit({ id, x, y: y0, w, h: y1 - y0, ...o }); };
      if (it.kind === 'head') { left(it.t, x, mid, w, 34, 700); }
      else if (it.kind === 'word') left(it.t, x, mid, w, 28);
      else if (it.kind === 'note') it.lines.forEach((l, i) => left(l, x, y + 17 + i * 34, w, 27));
      else if (it.kind === 'button') {
        gel(id, x, y, w, h, it.t, null, { on: it.on, kind: it.lime ? 'lime' : '', off: it.off, px: 30, noHit: true });
        if (it.svg) icon(it.svg, x + w / 2, mid, 38, it.on ? '#fff' : it.el.classList.contains('off') ? 'rgba(10,61,102,0.4)' : ink);
        if (it.dot) { g.beginPath(); g.arc(x + 38, mid, 15, 0, 7); g.fillStyle = it.dot; g.fill(); g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke(); }
        if (!it.off) hit({ late: true, fn: () => it.el.click() });
      } else if (it.kind === 'swatch' || it.kind === 'brush' || it.kind === 'image') {
        rr(x, y, w, h, 18); g.fillStyle = it.kind === 'swatch' ? it.color : it.dark ? '#152238' : 'rgba(255,255,255,0.85)'; g.fill();
        if (it.img) { try { const pw = it.iw || it.img.width, ph = it.ih || it.img.height, ih = it.kind === 'brush' ? h - 42 : h - 16, k = Math.min((w - 16) / pw, ih / ph); g.drawImage(it.img, x + (w - pw * k) / 2, y + 8 + (ih - ph * k) / 2, pw * k, ph * k); } catch { /* not ready */ } }
        if (it.kind === 'brush') { font(24, 600); g.fillStyle = it.dark ? '#dff2ff' : ink; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(it.t, x + w / 2, y + h - 20, w - 14); }
        g.lineWidth = it.on || hot ? 7 : 2; g.strokeStyle = it.on ? '#0a6fc2' : hot ? '#39b6ff' : 'rgba(50,130,190,0.45)'; rr(x, y, w, h, 18); g.stroke();
        if (it.el) hit({ late: true, fn: () => it.el.click() });
      } else if (it.kind === 'check') {
        rr(x + 4, y + 12, 40, 40, 11); g.fillStyle = it.el.checked ? '#1d9be6' : '#fff'; g.fill(); g.lineWidth = hot ? 5 : 3; g.strokeStyle = '#0a6fc2'; g.stroke();
        if (it.el.checked) { g.beginPath(); g.moveTo(x + 13, y + 33); g.lineTo(x + 21, y + 42); g.lineTo(x + 36, y + 23); g.lineWidth = 6; g.strokeStyle = '#fff'; g.stroke(); }
        left(it.t, x + 60, mid + 2, w - 64);
        hit({ fn: () => { it.el.click(); dirty = true; } });
      } else if (it.kind === 'select') {
        const lw = it.t ? Math.min(w * 0.45, (font(30, 500), g.measureText(it.t).width + 20)) : 0;
        if (it.t) left(it.t, x, mid + 2, lw);
        const s = it.el, go = (d) => { s.selectedIndex = (s.selectedIndex + d + s.options.length) % s.options.length; fire(s, 'change'); dirty = true; };
        gel(id, x + lw, y, w - lw, h, `◀   ${text(s.options[s.selectedIndex])}   ▶`, null, { px: 30, noHit: true });
        hit({ fn: (mx) => go(mx < x + lw + (w - lw) / 2 ? -1 : 1) });
      } else if (it.kind === 'slider') {
        const e = it.el, lo = +e.min, hi = +e.max, st = +e.step || 1, v = (e.value - lo) / (hi - lo || 1), y2 = y + 60, x0 = x + 20, w0 = w - 40;
        left(it.t, x, y + 20, w - 230); font(30); g.textAlign = 'right'; g.fillText(text(it.out), x + w, y + 20, 220);
        rr(x0, y2 - 9, w0, 18, 9); g.fillStyle = 'rgba(10,80,140,0.22)'; g.fill();
        rr(x0, y2 - 9, Math.max(18, w0 * v), 18, 9); g.fillStyle = '#1d9be6'; g.fill();
        g.beginPath(); g.arc(x0 + w0 * v, y2, hot ? 23 : 19, 0, 7); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 4; g.strokeStyle = '#0a6fc2'; g.stroke();
        hit({ drag: true, fn: (mx) => { const nv = lo + Math.round(Math.max(0, Math.min(1, (mx - x0) / w0)) * (hi - lo) / st) * st; if (Math.abs(nv - e.value) > st / 2) { e.value = nv; fire(e, 'input'); } }, up: () => fire(e, 'change') });
      } else if (it.kind === 'field') {
        rr(x, y, w, h, 20); g.fillStyle = '#fff'; g.fill(); g.lineWidth = hot ? 5 : 3; g.strokeStyle = '#0a6fc2'; g.stroke();
        left(it.el.type === 'password' ? '•'.repeat(it.el.value.length) : it.el.value || it.el.placeholder || '', x + 22, mid + 2, w - 44);
        hit({ late: true, fn: () => { it.el.blur(); it.el.focus(); } }); // opens the headset's keyboard
      } else if (it.kind === 'color') {
        colorBox(id, x, y, 560, h, it.hex.value, (c, done) => { it.hex.value = c; fire(it.hex, 'input'); if (done) fire(it.hex, 'change'); }, top, bottom);
      }
    }
    g.restore();
    if (max > 0) { // scroll bar
      const track = bottom - top - 16, size = Math.max(70, track * (bottom - top) / height), sy = top + 8 + (track - size) * (at / max);
      rr(984, top + 8, 18, track, 9); g.fillStyle = 'rgba(10,80,140,0.18)'; g.fill();
      rr(984, sy, 18, size, 9); g.fillStyle = hover() === 'pbar' ? '#0a6fc2' : '#1d9be6'; g.fill();
      addHit({ id: 'pbar', x: 972, y: top, w: 46, h: bottom - top, drag: true, fn: (x, y) => scroll.set(key, Math.max(0, Math.min(1, (y - top - 8 - size / 2) / (track - size))) * max) });
    }
  }
  /** Changes whenever the panel needs painting again. */
  function stamp() {
    let v = '';
    for (const r of roots) if (r.tagName === 'INPUT') v += r.value;
    for (const r of roots) for (const f of r.querySelectorAll('input.cw-hex, input[type=text], input:not([type])')) v += f.value;
    for (const r of roots) for (const f of r.querySelectorAll('video')) v += Math.floor(f.currentTime * 15);
    return `${key}|${dirty ? ++turn : turn}|${scroll.get(key) || 0}|${v}`;
  }
  const panel = { show, hide, draw, stamp, drag: null, touch() { dirty = true; }, /** Shows the part of the panel under this heading. */ jump(head) { jumpTo = head; dirty = true; }, scrollBy(d) { if (key) scroll.set(key, Math.max(0, (scroll.get(key) || 0) + d)); } };
  return panel;
}
