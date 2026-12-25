import { Signal, Handshake, newSid, hostTopic, viewerTopic } from './link.js';

const $ = (id) => document.getElementById(id);
const group = (s, n = 3) => s.replace(new RegExp(`(\\d{${n}})(?=\\d)`, 'g'), '$1 ');
const info = await window.devisu.info();

const HANDSHAKE_MS = 10_000; // scambio di chiavi
const ANSWER_MS = 60_000;    // attesa di "Accetta"
const CONNECT_MS = 25_000;   // collegamento diretto
const LOST_MS = 10_000;      // caduta di rete a sessione aperta

const NO_ROUTE = 'I due PC si sono trovati, ma le reti bloccano il collegamento diretto. '
  + 'Prova con un\'altra rete, oppure configura un relay (vedi README).';

// Una sola sessione alla volta, in uscita o in entrata.
let s = null;
let lastRequest = 0;

const signal = new Signal(info.brokers, (online) => {
  $('net').textContent = online ? 'Pronto a ricevere collegamenti' : 'Nessuna connessione a Internet. Riprovo…';
});

/* ---------- interfaccia ---------- */

$('my-id').textContent = group(info.id);

function showHome() {
  const host = s?.role === 'host' ? s.phase : null;
  $('mine-ask').hidden = host !== 'asking';
  $('mine-live').hidden = host !== 'live';
  $('mine-idle').hidden = host === 'asking' || host === 'live';
  $('mine').classList.toggle('alert', host === 'asking' || host === 'live');
  const calling = s?.role === 'viewer';
  $('call').hidden = calling;
  $('calling').hidden = !calling;
  $('connect').disabled = !!s;
  $('viewer').hidden = !(calling && s.phase === 'live');
  $('home').hidden = !$('viewer').hidden;
}

const setError = (t) => { $('error').textContent = t || ''; };

/* ---------- ciclo di vita ---------- */

function begin(role, sid) {
  setError('');
  s = { role, sid, phase: 'handshake', pendingIce: [], topic: null, queue: Promise.resolve() };
  return s;
}

function timer(ses, ms, fn) {
  clearTimeout(ses.timer);
  ses.timer = setTimeout(() => { if (s === ses) fn(); }, ms);
}

// Chiude la sessione. `tell`: messaggio per l'altro PC; `error`: testo da mostrare qui.
async function end(ses, { error, tell } = {}) {
  if (!ses || s !== ses) return;
  s = null;
  clearTimeout(ses.timer);
  if (ses.role === 'host') {
    window.devisu.hostStop();
    window.devisu.attention(false);
  } else {
    signal.unlisten(viewerTopic(ses.sid));
    if (ses.phase === 'live') window.devisu.viewing(false);
    if (document.fullscreenElement) document.exitFullscreen();
    $('video').srcObject = null;
  }
  ses.stream?.getTracks().forEach((t) => t.stop());
  ses.pc?.close();
  showHome();
  setError(error);
  if (tell && ses.box) sendBox(ses, { k: tell });
}

async function sendBox(ses, obj) {
  signal.send(ses.topic, { t: 'box', sid: ses.sid, ...(await ses.box.seal(obj)) });
}

function createPeer(ses) {
  const pc = new RTCPeerConnection({ iceServers: info.iceServers, bundlePolicy: 'max-bundle' });
  ses.pc = pc;
  pc.onicecandidate = (e) => { if (e.candidate) sendBox(ses, { k: 'ice', c: e.candidate.toJSON() }); };
  pc.onconnectionstatechange = () => {
    if (s !== ses) return;
    if (pc.connectionState === 'connected') {
      clearTimeout(ses.timer);
      ses.connected = true;
      if (ses.role === 'viewer') $('viewer-state').textContent = '';
    } else if (pc.connectionState === 'failed') {
      end(ses, { tell: 'bye', error: ses.connected ? 'Collegamento perso.' : NO_ROUTE });
    } else if (pc.connectionState === 'disconnected') {
      if (ses.role === 'host') window.devisu.input(['up']);
      else $('viewer-state').textContent = 'Rete instabile…';
      timer(ses, LOST_MS, () => end(ses, { tell: 'bye', error: 'Collegamento perso.' }));
    }
  };
  timer(ses, CONNECT_MS, () => end(ses, { tell: 'bye', error: NO_ROUTE }));
  return pc;
}

async function addIce(ses, c) {
  if (!ses.pc?.remoteDescription) { if (ses.pendingIce.length < 100) ses.pendingIce.push(c); return; }
  await ses.pc.addIceCandidate(c).catch((e) => console.warn('ice', e.message));
}

async function setRemote(ses, type, sdp) {
  await ses.pc.setRemoteDescription({ type, sdp });
  for (const c of ses.pendingIce.splice(0)) await addIce(ses, c);
}

// I messaggi di una sessione si elaborano uno alla volta.
function enqueue(ses, fn) {
  ses.queue = ses.queue.then(() => (s === ses ? fn() : null)).catch((e) => {
    console.error(e);
    end(ses, { tell: 'bye', error: `Collegamento non riuscito: ${e.message}` });
  });
}

/* ---------- questo PC viene visto ---------- */

function onHostMessage(msg) {
  if (typeof msg.sid !== 'string' || !/^[0-9a-f]{32}$/.test(msg.sid)) return;
  if (msg.t === 'req') return onRequest(msg);
  const ses = s;
  if (ses?.role !== 'host' || ses.sid !== msg.sid) return;
  if (msg.t === 'reveal' && !ses.box) enqueue(ses, () => onReveal(ses, msg));
  else if (msg.t === 'box' && ses.box) enqueue(ses, async () => onHostBox(ses, await ses.box.open(msg)));
}

async function onRequest(msg) {
  const topic = viewerTopic(msg.sid);
  // L'intervallo minimo impedisce anche di provare a raffica finché il codice non combacia.
  if (s || Date.now() - lastRequest < 1500) return signal.send(topic, { t: 'busy' });
  if (typeof msg.commit !== 'string') return;
  lastRequest = Date.now();
  const ses = begin('host', msg.sid);
  ses.topic = topic;
  ses.commit = msg.commit;
  showHome();
  timer(ses, HANDSHAKE_MS, () => end(ses));
  ses.hs = await Handshake.create();
  if (s === ses) signal.send(topic, { t: 'chal', pub: ses.hs.pubText, nonce: ses.hs.nonceText });
}

async function onReveal(ses, msg) {
  let done;
  try { done = await ses.hs.finish('host', msg.pub, msg.nonce, ses.commit); } catch { return end(ses); }
  const hello = await done.box.open(msg);
  if (s !== ses) return;
  if (hello?.k !== 'hello') return end(ses);
  ses.box = done.box;
  ses.name = String(hello.name).slice(0, 80);
  ses.phase = 'asking';
  $('ask-title').textContent = `${ses.name} vuole vedere questo PC`;
  $('ask-code').textContent = group(done.code);
  $('ask-control').checked = true;
  showHome();
  window.devisu.attention(true);
  $('reject').focus(); // un Invio premuto per caso non deve accettare
  timer(ses, ANSWER_MS, () => end(ses, { tell: 'reject' }));
}

async function accept() {
  const ses = s;
  if (ses?.role !== 'host' || ses.phase !== 'asking') return;
  ses.phase = 'live';
  ses.control = $('ask-control').checked;
  $('live-title').textContent = `${ses.name} è collegato a questo PC`;
  $('live-text').textContent = ses.control ? 'Vede lo schermo e può usare mouse e tastiera.' : 'Vede solo lo schermo.';
  showHome();
  const pc = createPeer(ses);
  enqueue(ses, async () => {
    await window.devisu.hostStart({ name: ses.name, control: ses.control });
    ses.displays = await window.devisu.displays();
    const track = await captureScreen(ses, 0);
    const ch = pc.createDataChannel('ctrl');
    ses.ch = ch;
    ch.onopen = () => sendScreens(ses);
    ch.onmessage = (e) => onControl(ses, e.data);
    ch.onclose = () => end(ses);
    ses.sender = pc.addTrack(track, ses.stream);
    await pc.setLocalDescription();
    const p = ses.sender.getParameters();
    p.degradationPreference = 'maintain-resolution';
    for (const x of p.encodings) { x.maxBitrate = 12_000_000; x.maxFramerate = 30; }
    await ses.sender.setParameters(p);
    await sendBox(ses, { k: 'offer', sdp: pc.localDescription.sdp, name: info.name, control: ses.control });
  });
}

async function captureScreen(ses, index) {
  const id = await window.devisu.capture(ses.displays[index].id);
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: id, maxWidth: 3840, maxHeight: 2160, maxFrameRate: 30 } },
  });
  const track = stream.getVideoTracks()[0];
  if (s !== ses) { track.stop(); throw new Error('sessione terminata'); }
  track.contentHint = 'detail'; // testo nitido prima che fluidità
  ses.stream?.getTracks().forEach((t) => t.stop());
  ses.stream = stream;
  ses.current = index;
  return track;
}

const sendScreens = (ses) => ses.ch.send(JSON.stringify(['screens', ses.displays.map((d) => d.label), ses.current]));

function onControl(ses, data) {
  if (s !== ses || typeof data !== 'string' || data.length > 1000) return;
  let msg;
  try { msg = JSON.parse(data); } catch { return; }
  if (!Array.isArray(msg)) return;
  if (msg[0] === 'screen') {
    const i = msg[1];
    if (!Number.isInteger(i) || !ses.displays[i] || i === ses.current) return;
    enqueue(ses, async () => {
      await ses.sender.replaceTrack(await captureScreen(ses, i));
      sendScreens(ses);
    });
  } else if (ses.control) window.devisu.input(msg);
}

async function onHostBox(ses, m) {
  if (!m || s !== ses) return;
  if (m.k === 'answer' && ses.pc?.signalingState === 'have-local-offer') await setRemote(ses, 'answer', m.sdp);
  else if (m.k === 'ice') await addIce(ses, m.c);
  else if (m.k === 'bye') end(ses);
}

/* ---------- questo PC guarda ---------- */

async function call(id) {
  if (s) return;
  if (!/^\d{9}$/.test(id)) return setError('Il numero ha 9 cifre.');
  if (id === info.id) return setError('Questo è il numero di questo PC. Scrivi quello dell\'altro.');
  if (!signal.online) return setError('Nessuna connessione a Internet.');
  const ses = begin('viewer', newSid());
  ses.topic = hostTopic(id);
  $('calling-title').textContent = `Cerco ${group(id)}…`;
  $('calling-code').textContent = '';
  $('calling-text').textContent = '';
  showHome();
  timer(ses, HANDSHAKE_MS, () => end(ses, {
    error: 'Nessuna risposta. Controlla il numero e che Devisu sia aperto sull\'altro PC.',
  }));
  try {
    ses.hs = await Handshake.create();
    await signal.listen(viewerTopic(ses.sid), (msg) => onViewerMessage(ses, msg));
    if (s === ses) signal.send(ses.topic, { t: 'req', sid: ses.sid, commit: await ses.hs.commit() });
  } catch (e) {
    console.error(e);
    end(ses, { error: 'Il servizio di collegamento non risponde. Riprova fra poco.' });
  }
}

function onViewerMessage(ses, msg) {
  if (s !== ses) return;
  if (msg.t === 'busy' && !ses.box) end(ses, { error: 'L\'altro PC è occupato. Riprova fra poco.' });
  else if (msg.t === 'chal' && !ses.challenged) {
    ses.challenged = true;
    enqueue(ses, async () => {
      const done = await ses.hs.finish('viewer', msg.pub, msg.nonce);
      ses.box = done.box;
      ses.phase = 'waiting';
      $('calling-title').textContent = 'In attesa che accetti';
      $('calling-code').textContent = group(done.code);
      $('calling-text').textContent = 'Leggi questo codice di conferma all\'altra persona: deve vedere lo stesso.';
      timer(ses, ANSWER_MS + 5000, () => end(ses, { tell: 'bye', error: 'Nessuna risposta dall\'altra persona.' }));
      const hello = await ses.box.seal({ k: 'hello', name: info.name });
      signal.send(ses.topic, { t: 'reveal', sid: ses.sid, pub: ses.hs.pubText, nonce: ses.hs.nonceText, ...hello });
    });
  } else if (msg.t === 'box') enqueue(ses, async () => { if (ses.box) await onViewerBox(ses, await ses.box.open(msg)); });
}

async function onViewerBox(ses, m) {
  if (!m || s !== ses) return;
  if (m.k === 'reject') end(ses, { error: 'La richiesta è stata rifiutata.' });
  else if (m.k === 'bye') end(ses, { error: 'L\'altra persona ha chiuso il collegamento.' });
  else if (m.k === 'ice') await addIce(ses, m.c);
  else if (m.k === 'offer' && !ses.pc) {
    const pc = createPeer(ses);
    ses.control = m.control === true;
    $('calling-title').textContent = 'Collegamento in corso…';
    pc.ontrack = (e) => { $('video').srcObject = e.streams[0]; };
    pc.ondatachannel = (e) => {
      ses.ch = e.channel;
      ses.ch.onmessage = (ev) => onScreens(ses, ev.data);
      ses.ch.onclose = () => end(ses, { error: 'Il collegamento è stato chiuso.' });
      openViewer(ses, String(m.name).slice(0, 80));
    };
    await setRemote(ses, 'offer', m.sdp);
    await pc.setLocalDescription();
    await sendBox(ses, { k: 'answer', sdp: pc.localDescription.sdp });
  }
}

function openViewer(ses, name) {
  if (s !== ses) return;
  ses.phase = 'live';
  $('viewer-name').textContent = name;
  $('viewer-state').textContent = '';
  $('video').classList.toggle('control', ses.control);
  $('screens').hidden = true;
  window.devisu.viewing(true);
  showHome();
  if (!ses.control) $('viewer-name').textContent += ' (sola visione)';
  $('video').focus();
}

function onScreens(ses, data) {
  let msg;
  try { msg = JSON.parse(data); } catch { return; }
  if (s !== ses || !Array.isArray(msg) || msg[0] !== 'screens' || !Array.isArray(msg[1])) return;
  $('screens').replaceChildren(...msg[1].slice(0, 16).map((label, i) => new Option(String(label), i, false, i === msg[2])));
  $('screens').hidden = msg[1].length < 2;
}

/* ---------- mouse e tastiera verso l'altro PC ---------- */

const video = $('video');
const sendInput = (...msg) => {
  if (s?.role === 'viewer' && s.control && s.ch?.readyState === 'open') s.ch.send(JSON.stringify(msg));
};

// Posizione 0..1 dentro l'immagine, escluse le bande nere.
function pos(e) {
  const r = video.getBoundingClientRect();
  if (!video.videoWidth) return [0, 0];
  const k = Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
  const w = video.videoWidth * k, h = video.videoHeight * k;
  const c = (v) => Math.round(Math.min(1, Math.max(0, v)) * 1e5) / 1e5;
  return [c((e.clientX - r.left - (r.width - w) / 2) / w), c((e.clientY - r.top - (r.height - h) / 2) / h)];
}

let pendingMove = null;
const flushMove = () => { if (pendingMove) sendInput('m', ...pendingMove); pendingMove = null; };
video.addEventListener('pointermove', (e) => {
  if (!pendingMove) requestAnimationFrame(flushMove);
  pendingMove = pos(e);
});
// mousedown/up e non pointerdown/up: questi ultimi non scattano per il secondo tasto premuto insieme al primo.
video.addEventListener('pointerdown', (e) => video.setPointerCapture(e.pointerId));
for (const type of ['mousedown', 'mouseup']) {
  video.addEventListener(type, (e) => {
    e.preventDefault();
    video.focus();
    pendingMove = null;
    sendInput('b', e.button, type === 'mousedown' ? 1 : 0, ...pos(e));
  });
}
for (const type of ['contextmenu', 'auxclick', 'dragstart']) video.addEventListener(type, (e) => e.preventDefault());
video.addEventListener('wheel', (e) => {
  e.preventDefault();
  const k = e.deltaMode === 1 ? 40 : 1.2; // righe o pixel -> unità di Windows (120 = uno scatto)
  sendInput('w', e.deltaX * k, e.deltaY * k);
}, { passive: false });
for (const type of ['keydown', 'keyup']) {
  video.addEventListener(type, (e) => {
    if (!s?.control) return;
    e.preventDefault();
    sendInput('k', e.code, type === 'keydown' ? 1 : 0);
  });
}
video.addEventListener('blur', () => sendInput('up'));
window.addEventListener('blur', () => sendInput('up'));

/* ---------- comandi ---------- */

const peerInput = $('peer-id');
peerInput.addEventListener('input', () => {
  const atEnd = peerInput.selectionStart === peerInput.value.length;
  const text = group(peerInput.value.replace(/\D/g, '').slice(0, 9));
  if (atEnd) peerInput.value = text;
  setError('');
});
peerInput.addEventListener('paste', (e) => {
  e.preventDefault();
  peerInput.value = group(e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 9));
});
$('call').addEventListener('submit', (e) => { e.preventDefault(); call(peerInput.value.replace(/\D/g, '')); });
$('cancel').onclick = () => end(s, { tell: 'bye' });
$('accept').onclick = accept;
$('reject').onclick = () => end(s, { tell: 'reject' });
$('stop').onclick = () => end(s, { tell: 'bye' });
$('hangup').onclick = () => end(s, { tell: 'bye' });
$('screens').onchange = (e) => {
  if (s?.ch?.readyState === 'open') s.ch.send(JSON.stringify(['screen', Number(e.target.value)]));
  video.focus();
};
$('full').onclick = async () => {
  if (document.fullscreenElement) return document.exitFullscreen();
  await document.documentElement.requestFullscreen();
  // Con la tastiera bloccata anche Alt+Tab, Esc e il tasto Windows vanno all'altro PC.
  await navigator.keyboard?.lock().catch((e) => console.warn('tastiera', e.message));
  video.focus();
};
document.addEventListener('fullscreenchange', () => {
  $('full').textContent = document.fullscreenElement ? 'Esci da schermo intero' : 'Schermo intero';
});
$('copy').onclick = () => {
  window.devisu.copy(info.id);
  $('copy').textContent = 'Numero copiato';
  setTimeout(() => { $('copy').textContent = 'Copia numero'; }, 1500);
};
window.devisu.onStop(() => { if (s?.role === 'host') end(s, { tell: 'bye' }); });
window.addEventListener('beforeunload', () => s?.pc?.close());

signal.listen(hostTopic(info.id), onHostMessage).catch((e) => console.warn('iscrizione', e));
showHome();
