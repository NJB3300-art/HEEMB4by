// heemb4by VR – sessions: up to 3 people in one scene, joined with a 4-digit code.
// The headsets talk straight to each other. A free matchmaking service (PeerJS) is only used to find each other.
// Every friend has their own three lanes, so nobody's slow Wi-Fi holds up anyone else:
//   live  – where heads and hands are. Late ones are thrown away, never waited for.
//   doc   – changes to the scene, in order.
//   files – models and sounds, in small pieces, in the background.
const PREFIX = 'heemb4byvr1-', SERVER = {}, MAX = 3, PIECE = 16384;
let lib = null;
function load() {
  return (lib ||= new Promise((ok, no) => {
    if (window.Peer) { ok(window.Peer); return; }
    const s = document.createElement('script'); s.src = new URL('./peerjs.min.js', import.meta.url).href;
    s.onload = () => (window.Peer ? ok(window.Peer) : no(new Error('peer'))); s.onerror = () => { lib = null; no(new Error('peer')); };
    document.head.append(s);
  }));
}
const digits = () => String(crypto.getRandomValues(new Uint16Array(1))[0] % 9000 + 1000);

/** One friend: three lanes and what we know about the connection. */
function makeLink(conn, on) {
  const pc = conn.peerConnection, link = { conn, live: null, doc: null, files: null, rtt: 80, heard: performance.now(), closed: false };
  const lane = (name, id, opts) => { const c = pc.createDataChannel(name, { negotiated: true, id, ...opts }); c.binaryType = 'arraybuffer'; return c; };
  link.live = lane('live', 100, { ordered: false, maxRetransmits: 0 });
  link.doc = lane('doc', 101, {}); link.files = lane('files', 102, {});
  /* a message is a line of text, and after it the raw bytes it announced */
  const talker = (c, high) => {
    const queue = []; let busy = false, need = null, got = 0;
    c.bufferedAmountLowThreshold = high / 4;
    const room = () => new Promise((r) => { if (c.readyState !== 'open' || c.bufferedAmount < high) r(); else { const t = setTimeout(r, 1000); c.addEventListener('bufferedamountlow', () => { clearTimeout(t); r(); }, { once: true }); } });
    async function pump() {
      if (busy) return; busy = true;
      try {
        if (c.readyState === 'connecting') await new Promise((r) => { c.addEventListener('open', r, { once: true }); c.addEventListener('close', r, { once: true }); });
        while (queue.length && c.readyState === 'open') {
          const [m, bins] = queue.shift();
          await room(); if (c.readyState !== 'open') break;
          const text = JSON.stringify({ ...m, $b: bins.map((b) => b.byteLength) });
          // long text goes as bytes too, since one piece can only be so big
          if (text.length > PIECE) { const u = new TextEncoder().encode(text); c.send(JSON.stringify({ $long: u.byteLength })); await bytes(u); } else c.send(text);
          for (const b of bins) await bytes(new Uint8Array(b.buffer || b, b.byteOffset || 0, b.byteLength));
        }
      } catch { /* the lane closed; the link notices */ } finally { busy = false; }
    }
    async function bytes(u) { for (let i = 0; i < u.byteLength; i += PIECE) { if (c.bufferedAmount > high) await room(); if (c.readyState !== 'open') return; c.send(u.slice(i, i + PIECE)); } }
    const done = () => { const n = need; need = null; const at = [0]; for (const l of n.sizes) at.push(at[at.length - 1] + l); if (n.long) { begin(JSON.parse(new TextDecoder().decode(n.buf))); } else on.message(link, n.m, n.sizes.map((l, i) => n.buf.slice(at[i], at[i + 1]).buffer)); };
    function begin(m) { const sizes = m.$b || []; delete m.$b; const total = sizes.reduce((a, b) => a + b, 0); if (total) { need = { m, sizes, buf: new Uint8Array(total) }; got = 0; } else on.message(link, m, sizes.map(() => new ArrayBuffer(0))); }
    c.addEventListener('message', (e) => {
      link.heard = performance.now();
      if (typeof e.data === 'string') { const m = JSON.parse(e.data); if (m.$long) { need = { long: true, sizes: [m.$long], buf: new Uint8Array(m.$long) }; got = 0; } else begin(m); return; }
      if (!need) return;
      need.buf.set(new Uint8Array(e.data), got); got += e.data.byteLength;
      if (got >= need.buf.byteLength) done();
    });
    return (m, bins = []) => { queue.push([m, bins]); pump(); };
  };
  link.send = talker(link.doc, 256 * 1024); link.sendFile = talker(link.files, 128 * 1024);
  link.live.addEventListener('message', (e) => {
    link.heard = performance.now();
    const v = new DataView(e.data);
    if (v.getUint8(0) === 1) { v.setUint8(0, 2); link.sendLive(e.data); return; } // "are you there?"
    if (v.getUint8(0) === 2) { link.rtt += (performance.now() - v.getFloat64(1) - link.rtt) * 0.3; return; }
    on.live(link, e.data);
  });
  /** Newest news only: if the line is backed up, this one is skipped. */
  link.sendLive = (buf) => { if (link.live.readyState === 'open' && link.live.bufferedAmount < 12000) { try { link.live.send(buf); } catch { /* closing */ } } };
  link.close = () => { if (link.closed) return; link.closed = true; clearInterval(beat); on.gone(link); setTimeout(() => conn.close(), 60); };
  let beatAt = performance.now();
  const beat = setInterval(() => {
    const now = performance.now(); if (now - beatAt > 3000) link.heard = now; beatAt = now; // this headset was the one that paused, so give the line a fresh chance
    const b = new DataView(new ArrayBuffer(9)); b.setUint8(0, 1); b.setFloat64(1, performance.now()); link.sendLive(b.buffer);
    if (performance.now() - link.heard > 15000 || pc.connectionState === 'failed') link.close();
  }, 1000);
  conn.on('close', link.close); conn.on('error', link.close);
  return link;
}

/**
 * hooks: { name(), changed(), ask(), message(who, m, bins), live(who, buf), joined(who), left(who), welcome(), ended(why), toast(text) }
 * Everyone has a seat: 0 is whoever made the session.
 */
export function createNet(hooks) {
  let peer = null, links = new Map(), waiting = [], voice = null, calls = new Map(), tries = 0, stopping = false, wantVoice = true;
  const net = { state: 'off', code: '', seat: 0, people: new Map(), waiting, token: '', muted: false, voiceOk: false };
  const set = (s) => { net.state = s; hooks.changed(); };
  const host = () => net.state !== 'off' && net.seat === 0;
  const seatOf = (link) => [...links].find(([, l]) => l === link)?.[0];
  const roster = () => { const all = [{ seat: 0, name: hooks.name() || 'Host', id: PREFIX + net.code }, ...[...net.people].map(([seat, p]) => ({ seat, name: p.name, id: p.id }))]; for (const [s, l] of links) if (l.ready) l.send({ t: '$people', all, you: s }); };
  const on = {
    message(link, m, bins) {
      const who = seatOf(link);
      if (m.t === '$in') { net.seat = m.you; net.token = m.token; tries = 0; link.ready = true; set('on'); hooks.welcome(); return; }
      if (m.t === '$no') { stop(m.why); return; }
      if (m.t === '$people') {
        const now = new Set(m.all.map((p) => p.seat));
        for (const s of [...net.people.keys()]) if (!now.has(s)) { net.people.delete(s); hangUp(s); hooks.left(s); }
        for (const p of m.all) if (p.seat !== net.seat) { const isNew = !net.people.has(p.seat); net.people.set(p.seat, { name: p.name, id: p.id }); if (isNew) hooks.joined(p.seat); }
        ringAll(); hooks.changed(); return;
      }
      if (m.t === '$bye') { stop('The session was ended'); return; }
      if (who !== undefined && (link.ready || net.seat !== 0)) hooks.message(who, m, bins);
    },
    live(link, buf) {
      const v = new DataView(buf);
      if (net.seat === 0) { // passed on to the third person, marked with whose it is
        const from = seatOf(link); if (!from || !link.ready) return;
        v.setUint8(1, from); for (const [s, l] of links) if (s !== from && l.ready) l.sendLive(buf);
      }
      hooks.live(v.getUint8(1), buf);
    },
    gone(link) {
      const who = seatOf(link), w = waiting.findIndex((x) => x.link === link);
      if (w >= 0) { waiting.splice(w, 1); hooks.changed(); }
      if (who === undefined || net.state === 'off') return;
      links.delete(who);
      if (net.seat === 0) { const p = net.people.get(who); net.people.delete(who); hangUp(who); hooks.left(who); roster(); hooks.toast(`${p?.name || 'Someone'} left`); hooks.changed(); return; }
      if (stopping) return;
      // the line to the host broke: try to get back in by itself
      if (net.token && tries < 12) { tries++; for (const s of [...net.people.keys()]) { net.people.delete(s); hangUp(s); hooks.left(s); } set('again'); setTimeout(dial, 700 * tries); } else stop('The connection was lost');
    },
  };
  function letIn(w, seat = null) {
    const i = waiting.indexOf(w); if (i >= 0) waiting.splice(i, 1);
    if (links.size >= MAX - 1) { w.link.send({ t: '$no', why: 'That session is full. 3 people is the most.' }); setTimeout(w.link.close, 1500); hooks.changed(); return; }
    let s = seat || 1; while (links.has(s)) s = s % (MAX - 1) + 1;
    const token = w.token || digits() + digits() + digits(); seats.set(token, s);
    links.set(s, w.link); w.link.ready = true; w.name ||= `Friend ${s}`; net.people.set(s, { name: w.name, id: w.link.conn.peer });
    w.link.send({ t: '$in', you: s, token }); roster(); hooks.toast(`${w.name} is in`); hooks.joined(s); ringAll(); hooks.changed();
  }
  const seats = new Map(); // so a friend whose Wi-Fi dropped gets back in without asking
  function arrive(conn) {
    conn.on('open', () => {
      const link = makeLink(conn, on), m = conn.metadata || {}, w = { link, name: String(m.name || '').slice(0, 20), token: seats.has(m.token) ? m.token : '' };
      if (w.token) { const old = links.get(seats.get(w.token)); if (old) old.close(); letIn(w, seats.get(w.token)); return; }
      if (links.size + waiting.length >= MAX - 1 + 2) { link.send({ t: '$no', why: 'That session is full. 3 people is the most.' }); setTimeout(link.close, 1500); return; }
      waiting.push(w); hooks.ask(w); hooks.changed();
    });
  }
  function dial() {
    if (net.state === 'off' || stopping || !peer) return;
    if (peer.disconnected && !peer.destroyed) { try { peer.reconnect(); } catch { /* next try */ } }
    const conn = peer.connect(PREFIX + net.code, { reliable: true, serialization: 'raw', metadata: { name: hooks.name(), token: net.token } });
    let open = false;
    const t = setTimeout(() => { if (!open) { conn.close(); lost(); } }, 25000);
    const lost = () => { clearTimeout(t); if (net.state === 'again' && tries < 12) { tries++; setTimeout(dial, 700 * tries); } else if (net.state !== 'off') stop("Couldn't reach that session. Check the code and both Wi-Fi connections."); };
    conn.on('open', () => { open = true; clearTimeout(t); links.set(0, makeLink(conn, on)); if (net.state === 'finding') set('asking'); });
    conn.on('error', () => { if (!open) lost(); });
  }
  function wire(p, ready) {
    p.on('open', ready);
    p.on('call', (c) => { // only people in this session are answered, so nobody can listen in by guessing a code
      const known = () => [...net.people.values()].some((x) => x.id === c.peer) || (net.seat > 0 && c.peer === PREFIX + net.code);
      const look = (left) => { if (known()) { c.answer(voice || undefined); hear(c); } else if (left && net.state !== 'off') setTimeout(look, 500, left - 1); else c.close(); };
      look(12);
    });
    p.on('disconnected', () => { if (!stopping && net.state !== 'off') setTimeout(() => { if (!p.destroyed && p.disconnected && peer === p) { try { p.reconnect(); } catch { /* later */ } } }, 2000); });
  }
  async function make() {
    if (net.state !== 'off') return;
    stopping = false; set('starting');
    await mic();
    let Peer; try { Peer = await load(); } catch { stop("Couldn't load. Check your Wi-Fi."); return; }
    const claim = (left) => {
      if (net.state !== 'starting') return;
      net.code = digits(); peer = new Peer(PREFIX + net.code, SERVER); const p = peer;
      wire(p, () => { if (net.state === 'starting') { net.seat = 0; set('on'); } });
      p.on('connection', arrive);
      p.on('error', (e) => { if (e.type === 'unavailable-id' && left) { p.destroy(); claim(left - 1); } else if (net.state === 'starting') stop("Couldn't make a session. Check your Wi-Fi and try again."); });
    };
    claim(8);
  }
  async function join(code) {
    if (net.state !== 'off') return;
    stopping = false; net.code = code; net.token = ''; tries = 0; set('finding');
    await mic();
    let Peer; try { Peer = await load(); } catch { stop("Couldn't load. Check your Wi-Fi."); return; }
    if (net.state !== 'finding') return;
    net.seat = 1; peer = new Peer(SERVER); let first = true; const p = peer;
    wire(p, () => { if (first) { first = false; dial(); } });
    p.on('error', (e) => { if (e.type === 'peer-unavailable') { if (net.state === 'again' && tries < 12) { tries++; setTimeout(dial, 1500 * tries); } else if (net.state !== 'on') stop(`No session with the code ${net.code}`); } else if (net.state === 'finding') stop("Couldn't connect. Check your Wi-Fi and try again."); });
  }
  function stop(why = '') {
    if (net.state === 'off') return;
    stopping = true; const was = net.state, wasHost = net.seat === 0;
    if (wasHost) for (const l of links.values()) l.send({ t: '$bye' });
    const all = [...links.values(), ...waiting.map((w) => w.link)], p = peer;
    for (const s of [...net.people.keys()]) { hangUp(s); hooks.left(s); }
    net.state = 'off'; net.people.clear(); links = new Map(); waiting.length = 0; seats.clear(); net.token = ''; peer = null; net.seat = 0;
    setTimeout(() => { for (const l of all) l.close(); p?.destroy(); }, wasHost ? 400 : 100);
    voice?.getTracks().forEach((t) => t.stop()); voice = null; net.voiceOk = false;
    hooks.ended(why, was, wasHost); hooks.changed();
  }

  /* ---------- voices */
  async function mic() {
    if (voice || !wantVoice) return;
    try { voice = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }); net.voiceOk = true; voice.getTracks().forEach((t) => { t.enabled = !net.muted; }); } catch { net.voiceOk = false; hooks.toast("Your microphone is off, so friends can't hear you"); }
  }
  function hangUp(s) { const c = calls.get(s); if (c) { calls.delete(s); c.el?.remove(); c.call.close(); } }
  function hear(call) {
    const seat = [...net.people].find(([, p]) => p.id === call.peer)?.[0] ?? (net.seat && call.peer === PREFIX + net.code ? 0 : null);
    const keep = { call, el: null };
    if (seat !== null) { hangUp(seat); calls.set(seat, keep); }
    call.on('stream', (st) => { if (keep.el) return; const a = (keep.el = document.createElement('audio')); a.autoplay = true; a.srcObject = st; a.style.display = 'none'; document.body.append(a); a.play().catch(() => addEventListener('pointerdown', () => a.play().catch(() => {}), { once: true })); });
    call.on('close', () => keep.el?.remove());
  }
  /** The person who came later rings the others. Without a microphone you still hear them. */
  function ringAll() {
    for (const [s, p] of net.people) if (s > net.seat && !calls.has(s) && peer && !peer.disconnected) {
      const silent = () => { const ac = new (window.AudioContext || window.webkitAudioContext)(), d = ac.createMediaStreamDestination(); return d.stream; };
      const c = peer.call(p.id, voice || silent()); if (c) hear(c);
    }
  }
  return Object.assign(net, {
    make, join, stop, letIn, host, max: MAX,
    refuse(w) { const i = waiting.indexOf(w); if (i >= 0) waiting.splice(i, 1); w.link.send({ t: '$no', why: "They didn't let you in" }); setTimeout(w.link.close, 1000); hooks.changed(); },
    mute(on) { net.muted = on; voice?.getTracks().forEach((t) => { t.enabled = !on; }); hooks.changed(); },
    /** Your own microphone, for recording a line while you're also talking to friends. */
    voice: () => { if (!voice) return null; const s = voice.clone(); s.getTracks().forEach((t) => { t.enabled = true; }); return s; },
    to(seat, m, bins) { links.get(seat)?.send(m, bins); }, fileTo(seat, m, bins) { links.get(seat)?.sendFile(m, bins); },
    /** To everyone you have a line to, except one. */
    all(m, bins, except) { for (const [s, l] of links) if (s !== except && l.ready) l.send(m, bins); },
    allFiles(m, bins, except) { for (const [s, l] of links) if (s !== except && l.ready) l.sendFile(m, bins); },
    live(buf) { for (const l of links.values()) if (l.ready) l.sendLive(buf); },
    lag: (seat = 0) => links.get(seat)?.rtt ?? 80,
    seats: () => [...links.keys()],
  });
}
