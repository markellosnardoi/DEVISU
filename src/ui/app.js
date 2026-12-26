import { Signal, Handshake, Gate, newSid, hostTopic, viewerTopic } from './link.js';

const $ = (id) => document.getElementById(id);
const group = (s, n = 3) => s.replace(new RegExp(`(\\d{${n}})(?=\\d)`, 'g'), '$1 ');
const info = await window.devisu.info();
let contacts = await window.devisu.contacts();
const nickname = (id) => contacts.find((c) => c.id === id)?.name;

const HANDSHAKE_MS = 10_000; // scambio di chiavi
const ANSWER_MS = 60_000;    // attesa di "Accetta"
const CONNECT_MS = 25_000;   // collegamento diretto
const LOST_MS = 10_000;      // caduta di rete a sessione aperta

const NO_ROUTE = 'I due PC si sono trovati, ma le reti bloccano il collegamento diretto. '
  + 'Prova con un\'altra rete, oppure configura un relay (vedi README).';

// Una sola sessione alla volta, in uscita o in entrata.
let s = null;
let editing = null; // voce di rubrica aperta: { old }, old = null se nuova
let lastRequest = 0;
// Richieste in arrivo che non hanno ancora completato lo scambio di chiavi (sid → dati).
// Non occupano `s`: chi le lascia a metà non deve impedire di chiamare o di ricevere altri.
const pending = new Map();
const gate = new Gate();

const signal = new Signal(info.brokers, showNet);

/* ---------- interfaccia ---------- */

$('my-id').textContent = group(info.id);

function showNet() {
  let text = 'Pronto a ricevere collegamenti';
  if (!signal.online) text = 'Nessuna connessione a Internet. Riprovo…';
  else if (!$('receive').checked) text = 'Non ricevi richieste: per gli altri questo PC non risponde.';
  else if (gate.blocked(Date.now())) {
    const time = new Date(gate.until).toLocaleTimeString('it', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    text = `Richieste in pausa fino alle ${time}`;
  }
  $('net').textContent = text;
}

function showHome() {
  const host = s?.role === 'host' ? s.phase : null;
  $('mine-ask').hidden = host !== 'asking';
  $('mine-live').hidden = host !== 'live';
  $('mine-idle').hidden = host === 'asking' || host === 'live';
  $('mine').classList.toggle('alert', host === 'asking' || host === 'live');
  const calling = s?.role === 'viewer';
  $('call').hidden = calling || !!editing;
  $('edit').hidden = calling || !editing;
  $('calling').hidden = !calling;
  $('connect').disabled = !!s;
  $('contacts').inert = !!s;
  $('viewer').hidden = !(calling && s.phase === 'live');
  $('home').hidden = !$('viewer').hidden;
  if (s) $('news').close(); // non deve coprire una richiesta in arrivo
}

const setError = (t) => { $('error').textContent = t || ''; };

/* ---------- versione e novità ---------- */

$('version').textContent = `Versione ${info.version}`;

// Del Markdown servono solo titoli di versione, frasi ed elenchi. L'introduzione del file si salta.
function renderNews(text) {
  const out = [];
  let list = null;
  for (const line of text.slice(Math.max(0, text.search(/^## /m))).split(/\r?\n/)) {
    const [, mark, body] = /^(## |- )?(.*)$/.exec(line);
    if (mark === '- ') {
      if (!list) out.push(list = document.createElement('ul'));
      list.append(Object.assign(document.createElement('li'), { textContent: body }));
      continue;
    }
    list = null;
    if (body) out.push(Object.assign(document.createElement(mark ? 'h3' : 'p'), { textContent: body }));
  }
  $('news-text').replaceChildren(...out);
}

$('version').onclick = async () => {
  try { renderNews(await window.devisu.changelog()); } catch (e) {
    console.warn('novità', e.message);
    $('news-text').textContent = 'Elenco delle novità non disponibile.';
  }
  if (s || $('news').open) return;
  $('news').showModal();
  $('news-text').scrollTop = 0;
};
$('news-close').onclick = () => $('news').close();

/* ---------- rubrica ---------- */

function showContacts() {
  $('contacts').hidden = !contacts.length;
  $('contacts').replaceChildren(...contacts.map(({ id, name }) => {
    const li = document.createElement('li');
    const dial = document.createElement('button');
    dial.type = 'button';
    dial.className = 'call';
    dial.title = `Collegati a ${name}`;
    for (const text of [name, group(id)]) dial.append(Object.assign(document.createElement('span'), { textContent: text }));
    dial.onclick = () => { peerInput.value = group(id); call(id); };
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'link';
    edit.textContent = 'Modifica';
    edit.setAttribute('aria-label', `Modifica ${name}`);
    edit.onclick = () => openEditor(id);
    li.append(dial, edit);
    return li;
  }));
}

// Un numero già in rubrica si modifica, altrimenti se ne aggiunge uno nuovo.
function openEditor(id) {
  const name = nickname(id);
  editing = { old: name ? id : null };
  $('edit-title').textContent = name ? 'Modifica in rubrica' : 'Salva in rubrica';
  $('edit-id').value = group(id);
  $('edit-name').value = name || '';
  $('edit-error').textContent = '';
  $('edit-remove').hidden = !name;
  delete $('edit-remove').dataset.sure;
  $('edit-remove').textContent = 'Elimina dalla rubrica';
  showHome();
  $(id.length === 9 ? 'edit-name' : 'edit-id').focus();
}

function closeEditor() {
  editing = null;
  setError('');
  showContacts();
  showHome();
  peerInput.focus();
}

async function changeContacts(fn) {
  try { contacts = await fn(); } catch (e) {
    console.warn('rubrica', e.message);
    $('edit-error').textContent = 'Non riesco a salvare la rubrica su questo PC.';
    return;
  }
  closeEditor();
}

function saveContact() {
  const id = $('edit-id').value.replace(/\D/g, '');
  const name = $('edit-name').value.trim();
  const { old } = editing;
  const fail = (text, field) => { $('edit-error').textContent = text; $(field).focus(); };
  if (id.length !== 9) return fail('Il numero ha 9 cifre.', 'edit-id');
  if (id === info.id) return fail('Questo è il numero di questo PC.', 'edit-id');
  if (id !== old && nickname(id)) return fail(`Questo numero è già in rubrica: ${nickname(id)}.`, 'edit-id');
  if (!name) return fail('Scrivi un nome.', 'edit-name');
  peerInput.value = group(id);
  return changeContacts(() => window.devisu.saveContact({ old, id, name }));
}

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
    if (error) window.devisu.notice();
    if (ses.phase === 'asking') { // rifiutata, scaduta o ritirata
      gate.refused(Date.now());
      showNet();
      setTimeout(showNet, gate.until - Date.now() + 50);
    }
  } else {
    signal.unlisten(viewerTopic(ses.sid));
    if (ses.phase === 'live') window.devisu.viewing(false);
    if (document.fullscreenElement) document.exitFullscreen();
    $('video').srcObject = null;
  }
  ses.stream?.getTracks().forEach((t) => t.stop());
  ses.mic?.stop();
  ses.mic = null;
  $('peer-audio').srcObject = null;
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
  pc.ontrack = ({ track, streams }) => {
    if (s !== ses) return;
    if (track.kind === 'audio') $('peer-audio').srcObject = new MediaStream([track]);
    else if (ses.role === 'viewer') [$('video').srcObject] = streams;
  };
  pc.onconnectionstatechange = () => {
    if (s !== ses) return;
    if (pc.connectionState === 'connected') {
      clearTimeout(ses.timer);
      if (ses.role === 'viewer') $('viewer-state').textContent = '';
      else if (!ses.connected) {
        $('live-title').textContent = `${ses.name} è collegato a questo PC`;
        window.devisu.hostConnected();
      }
      ses.connected = true;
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

/* ---------- voce ---------- */

// Il microfono parte spento e, da spento, è chiuso davvero: anche Windows lo segna come non in uso.
// La traccia audio si concorda all'inizio (`ses.audio`), poi si accende e si spegne senza rinegoziare.
const MIC_ERRORS = {
  NotFoundError: 'Nessun microfono trovato su questo PC.',
  NotAllowedError: 'Windows blocca il microfono (Impostazioni, Privacy).',
  NotReadableError: 'Il microfono è occupato o non risponde.',
};

function showVoice(ses) {
  if (s !== ses) return;
  const voice = {
    available: !!ses.audio,
    on: !!ses.mic,
    busy: !!ses.micBusy,
    label: ses.mic ? 'Disattiva microfono' : 'Attiva microfono',
    note: ses.audio
      ? ses.micNote || `L'altra persona ha il microfono ${ses.peerMic ? 'acceso' : 'spento'}.`
      : 'Per parlarsi serve la versione 1.3 su entrambi i PC.',
  };
  if (ses.role === 'host') return window.devisu.voice(voice); // sta nella barra ambra
  $('mic').hidden = !voice.available;
  $('mic').disabled = voice.busy;
  $('mic').textContent = voice.label;
  $('mic').classList.toggle('on', voice.on);
  $('tools').classList.toggle('mic-on', voice.on);
  $('voice').textContent = $('voice').title = voice.note;
}

// `remote`: il clic sembra arrivare dall'altro PC, che non deve poter aprire questo microfono.
async function toggleMic(ses, remote = false) {
  if (!ses?.audio || s !== ses || ses.micBusy) return;
  ses.micNote = '';
  if (ses.mic) closeMic(ses);
  else if (remote) ses.micNote = 'Può attivarlo solo chi è davanti a questo PC.';
  else {
    ses.micBusy = true;
    showVoice(ses);
    try { await openMic(ses); } catch (e) {
      console.warn('microfono', e.name, e.message);
      closeMic(ses);
      ses.micNote = MIC_ERRORS[e.name] || 'Il microfono non si è attivato.';
    }
    ses.micBusy = false;
  }
  showVoice(ses);
}

async function openMic(ses) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: false, audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const [track] = stream.getAudioTracks();
  if (s !== ses) return track.stop();
  ses.mic = track;
  track.onended = () => { // non scatta con stop(): microfono scollegato
    if (s !== ses || ses.mic !== track) return;
    closeMic(ses);
    ses.micNote = 'Il microfono si è scollegato.';
    showVoice(ses);
  };
  await ses.audio.sender.replaceTrack(track);
  tellMic(ses);
}

function closeMic(ses) {
  ses.mic?.stop();
  ses.mic = null;
  ses.audio.sender.replaceTrack(null).catch(() => {}); // rifiuta solo a collegamento già chiuso
  tellMic(ses);
}

function tellMic(ses) {
  if (ses.ch?.readyState === 'open') ses.ch.send(JSON.stringify(['mic', !!ses.mic]));
}

function onPeerMic(ses, on) {
  ses.peerMic = on === true;
  ses.micNote = '';
  showVoice(ses);
}

/* ---------- questo PC viene visto ---------- */

function onHostMessage(msg) {
  if (typeof msg.sid !== 'string' || !/^[0-9a-f]{32}$/.test(msg.sid)) return;
  if (msg.t === 'req') return onRequest(msg);
  if (msg.t === 'reveal') return onReveal(msg);
  const ses = s;
  if (ses?.role !== 'host' || ses.sid !== msg.sid) return;
  if (msg.t === 'box') enqueue(ses, async () => onHostBox(ses, await ses.box.open(msg)));
}

async function onRequest(msg) {
  if (!$('receive').checked) return; // nessuna risposta: come se Devisu fosse chiuso
  const topic = viewerTopic(msg.sid);
  // L'intervallo minimo impedisce anche di provare a raffica finché il codice non combacia,
  // e limita da solo quante richieste possono restare a metà.
  if (s || Date.now() - lastRequest < 1500 || gate.blocked(Date.now())) return signal.send(topic, { t: 'busy' });
  if (typeof msg.commit !== 'string' || pending.has(msg.sid)) return;
  lastRequest = Date.now();
  const req = { sid: msg.sid, topic, commit: msg.commit };
  pending.set(req.sid, req);
  setTimeout(() => { if (pending.get(req.sid) === req) pending.delete(req.sid); }, HANDSHAKE_MS);
  const hs = await Handshake.create();
  if (pending.get(req.sid) !== req) return;
  req.hs = hs;
  signal.send(topic, { t: 'chal', pub: hs.pubText, nonce: hs.nonceText });
}

async function onReveal(msg) {
  const req = pending.get(msg.sid);
  if (!req?.hs) return;
  pending.delete(req.sid); // un solo tentativo
  let done;
  try { done = await req.hs.finish('host', msg.pub, msg.nonce, req.commit); } catch { return; }
  const hello = await done.box.open(msg);
  if (hello?.k !== 'hello' || !$('receive').checked) return;
  // Intanto può essere iniziata un'altra sessione, o una pausa.
  if (s || gate.blocked(Date.now())) return sendBox({ ...req, box: done.box }, { k: 'bye' });
  const ses = begin('host', req.sid);
  ses.topic = req.topic;
  ses.box = done.box;
  ses.phase = 'asking';
  // Il nome arriva solo quando chi chiama ha confermato il codice: prima non sa con chi parla.
  $('ask-title').textContent = 'Qualcuno vuole vedere questo PC';
  $('ask-state').textContent = 'Potrai accettare quando l\'altra persona avrà confermato il codice.';
  $('accept').disabled = true;
  $('ask-code').textContent = group(done.code);
  $('ask-control').checked = true;
  showHome();
  window.devisu.attention(true);
  $('reject').focus(); // un Invio premuto per caso non deve accettare
  timer(ses, ANSWER_MS, () => end(ses, { tell: 'late' }));
}

function onConfirm(ses, m) {
  ses.name = String(m.name || 'Qualcuno').slice(0, 80);
  ses.voice = m.voice === true; // prima della 1.3 una traccia audio guasterebbe il video
  $('ask-title').textContent = `${ses.name} vuole vedere questo PC`;
  $('ask-state').textContent = 'L\'altra persona ha confermato. Accetta solo se il codice è uguale anche per te.';
  $('accept').disabled = false;
  timer(ses, ANSWER_MS, () => end(ses, { tell: 'late' }));
}

async function accept() {
  const ses = s;
  if (ses?.role !== 'host' || ses.phase !== 'asking' || !ses.name) return;
  ses.phase = 'live';
  gate.reset();
  ses.control = $('ask-control').checked;
  $('live-title').textContent = `Collegamento con ${ses.name} in corso…`;
  $('live-text').textContent = ses.control ? 'Vede lo schermo e può usare mouse e tastiera.' : 'Vede solo lo schermo.';
  showHome();
  const pc = createPeer(ses);
  enqueue(ses, async () => {
    await window.devisu.hostStart({ name: ses.name, control: ses.control });
    ses.displays = await window.devisu.displays();
    const track = await captureScreen(ses, ses.displays[0].id);
    const ch = pc.createDataChannel('ctrl');
    ses.ch = ch;
    ch.onopen = () => { sendScreens(ses); showVoice(ses); };
    ch.onmessage = (e) => onControl(ses, e.data);
    ch.onclose = () => end(ses);
    ses.sender = pc.addTrack(track, ses.stream);
    // Fuori dal flusso dello schermo: la voce non deve aspettare il video.
    if (ses.voice) ses.audio = pc.addTransceiver('audio', { direction: 'sendrecv' });
    await pc.setLocalDescription();
    const p = ses.sender.getParameters();
    p.degradationPreference = 'maintain-resolution';
    for (const x of p.encodings) { x.maxBitrate = 12_000_000; x.maxFramerate = 30; }
    await ses.sender.setParameters(p);
    await sendBox(ses, { k: 'offer', sdp: pc.localDescription.sdp, name: info.name, control: ses.control });
  });
}

async function captureScreen(ses, displayId) {
  const id = await window.devisu.capture(displayId);
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: id, maxWidth: 3840, maxHeight: 2160, maxFrameRate: 30 } },
  });
  const track = stream.getVideoTracks()[0];
  if (s !== ses) { track.stop(); throw new Error('sessione terminata'); }
  track.contentHint = 'detail'; // testo nitido prima che fluidità
  ses.stream?.getTracks().forEach((t) => t.stop());
  ses.stream = stream;
  ses.current = displayId;
  const since = Date.now();
  track.onended = () => { // non scatta con stop(): la cattura si è interrotta da sola
    if (s !== ses || ses.stream !== stream) return;
    if (Date.now() - since < 2000) end(ses, { tell: 'bye', error: 'Lo schermo non si può più catturare.' });
    else refreshScreens(ses);
  };
  return track;
}

async function showScreen(ses, displayId) {
  await ses.sender.replaceTrack(await captureScreen(ses, displayId));
}

// Monitor collegati, scollegati o cattura interrotta. Se lo schermo condiviso non c'è più si passa al principale.
function refreshScreens(ses) {
  enqueue(ses, async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        ses.displays = await window.devisu.displays();
        const gone = !ses.displays.some((d) => d.id === ses.current);
        const ended = ses.stream.getVideoTracks()[0].readyState === 'ended';
        if (gone || ended) await showScreen(ses, gone ? ses.displays[0].id : ses.current);
        break;
      } catch (e) {
        if (s !== ses || attempt === 5) throw e;
        await new Promise((r) => setTimeout(r, 500)); // Windows sta ancora riordinando i monitor
      }
    }
    sendScreens(ses);
  });
}

function sendScreens(ses) {
  const text = JSON.stringify(['screens', ses.displays.map((d) => [d.id, d.label]), ses.current]);
  if (ses.ch.readyState !== 'open' || text === ses.sentScreens) return;
  ses.sentScreens = text;
  ses.ch.send(text);
}

function onControl(ses, data) {
  if (s !== ses || typeof data !== 'string' || data.length > 1000) return;
  let msg;
  try { msg = JSON.parse(data); } catch { return; }
  if (!Array.isArray(msg)) return;
  if (msg[0] === 'screen') {
    const id = msg[1];
    enqueue(ses, async () => {
      if (id === ses.current || !ses.displays.some((d) => d.id === id)) return;
      await showScreen(ses, id);
      sendScreens(ses);
    });
  } else if (msg[0] === 'mic') onPeerMic(ses, msg[1]);
  else if (ses.control) window.devisu.input(msg);
}

async function onHostBox(ses, m) {
  if (!m || s !== ses) return;
  if (m.k === 'answer' && ses.pc?.signalingState === 'have-local-offer') await setRemote(ses, 'answer', m.sdp);
  else if (m.k === 'ice') await addIce(ses, m.c);
  else if (m.k === 'confirm' && ses.phase === 'asking' && !ses.name) onConfirm(ses, m);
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
  ses.peer = id;
  $('calling-title').textContent = `Cerco ${nickname(id) || group(id)}…`;
  $('calling-code').textContent = '';
  $('calling-text').textContent = '';
  $('match').hidden = true;
  showHome();
  timer(ses, HANDSHAKE_MS, () => end(ses, {
    error: 'Nessuna risposta. Controlla il numero e che sull\'altro PC Devisu sia aperto, aggiornato e pronto a ricevere.',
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
      ses.phase = 'comparing';
      $('calling-title').textContent = 'Confronta il codice';
      $('calling-code').textContent = group(done.code);
      $('calling-text').textContent = 'Leggi questo codice all\'altra persona. Se non vede lo stesso, annulla: qualcuno si è messo in mezzo.';
      $('match').hidden = false;
      timer(ses, ANSWER_MS + 5000, () => end(ses, { tell: 'bye', error: 'Nessuna risposta dall\'altra persona.' }));
      const hello = await ses.box.seal({ k: 'hello' });
      signal.send(ses.topic, { t: 'reveal', sid: ses.sid, pub: ses.hs.pubText, nonce: ses.hs.nonceText, ...hello });
    });
  } else if (msg.t === 'box') enqueue(ses, async () => { if (ses.box) await onViewerBox(ses, await ses.box.open(msg)); });
}

// Prima di questo momento l'altro capo può essere chiunque: non riceve né nome né indirizzi IP.
function confirmCode() {
  const ses = s;
  if (ses?.role !== 'viewer' || ses.phase !== 'comparing') return;
  ses.phase = 'waiting';
  $('match').hidden = true;
  $('calling-title').textContent = 'In attesa che accetti';
  $('calling-text').textContent = 'Hai confermato il codice. Ora l\'altra persona deve premere Accetta.';
  timer(ses, ANSWER_MS + 5000, () => end(ses, { tell: 'bye', error: 'Nessuna risposta dall\'altra persona.' }));
  sendBox(ses, { k: 'confirm', name: info.name, voice: true });
}

async function onViewerBox(ses, m) {
  if (!m || s !== ses) return;
  if (m.k === 'reject') end(ses, { error: 'La richiesta è stata rifiutata.' });
  else if (m.k === 'late') end(ses, { error: 'Tempo scaduto: la richiesta non è stata accettata.' });
  else if (m.k === 'bye') end(ses, { error: 'L\'altra persona ha chiuso il collegamento.' });
  else if (m.k === 'ice') await addIce(ses, m.c);
  else if (m.k === 'offer' && ses.phase === 'waiting' && !ses.pc) {
    const pc = createPeer(ses);
    ses.control = m.control === true;
    $('calling-title').textContent = 'Collegamento in corso…';
    pc.ondatachannel = (e) => {
      ses.ch = e.channel;
      ses.ch.onmessage = (ev) => onStatus(ses, ev.data);
      ses.ch.onclose = () => end(ses, { error: 'Il collegamento è stato chiuso.' });
      openViewer(ses, String(m.name).slice(0, 80));
    };
    await setRemote(ses, 'offer', m.sdp);
    ses.audio = pc.getTransceivers().find((t) => t.receiver.track.kind === 'audio');
    if (ses.audio) ses.audio.direction = 'sendrecv';
    await pc.setLocalDescription();
    await sendBox(ses, { k: 'answer', sdp: pc.localDescription.sdp });
  }
}

function openViewer(ses, name) {
  if (s !== ses) return;
  ses.phase = 'live';
  const nick = nickname(ses.peer);
  $('viewer-name').textContent = nick ? `${nick} · ${name}` : name;
  $('viewer-state').textContent = '';
  $('video').classList.toggle('control', ses.control);
  $('screens').hidden = true;
  showVoice(ses);
  window.devisu.viewing(true);
  showHome();
  if (!ses.control) $('viewer-name').textContent += ' (sola visione)';
  $('video').focus();
}

function onStatus(ses, data) {
  let msg;
  try { msg = JSON.parse(data); } catch { return; }
  if (s !== ses || !Array.isArray(msg)) return;
  if (msg[0] === 'mic') return onPeerMic(ses, msg[1]);
  if (msg[0] !== 'screens' || !Array.isArray(msg[1])) return;
  $('screens').replaceChildren(...msg[1].filter(Array.isArray).slice(0, 16).map(([id, label]) => new Option(String(label), String(id), false, id === msg[2])));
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
for (const [field, error] of [[peerInput, $('error')], [$('edit-id'), $('edit-error')]]) {
  field.addEventListener('input', () => {
    const atEnd = field.selectionStart === field.value.length;
    const text = group(field.value.replace(/\D/g, '').slice(0, 9));
    if (atEnd) field.value = text;
    error.textContent = '';
  });
  field.addEventListener('paste', (e) => {
    e.preventDefault();
    field.value = group(e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 9));
    error.textContent = '';
  });
}
$('save').onclick = () => openEditor(peerInput.value.replace(/\D/g, ''));
$('edit').addEventListener('submit', (e) => { e.preventDefault(); saveContact(); });
$('edit-name').addEventListener('input', () => { $('edit-error').textContent = ''; });
$('edit-cancel').onclick = closeEditor;
$('edit-remove').onclick = () => {
  const b = $('edit-remove');
  if (b.dataset.sure !== editing.old) { // il primo clic chiede conferma
    b.dataset.sure = editing.old;
    b.textContent = 'Premi ancora per eliminare';
    return;
  }
  changeContacts(() => window.devisu.removeContact(editing.old));
};
$('call').addEventListener('submit', (e) => { e.preventDefault(); call(peerInput.value.replace(/\D/g, '')); });
$('cancel').onclick = () => end(s, { tell: 'bye' });
$('match').onclick = confirmCode;
$('receive').onchange = () => {
  gate.reset(); // spegnere e riaccendere toglie anche la pausa
  if (!$('receive').checked) pending.clear();
  showNet();
};
$('accept').onclick = accept;
$('reject').onclick = () => end(s, { tell: 'reject' });
$('stop').onclick = () => end(s, { tell: 'bye' });
$('hangup').onclick = () => end(s, { tell: 'bye' });
$('screens').onchange = (e) => {
  if (s?.ch?.readyState === 'open') s.ch.send(JSON.stringify(['screen', e.target.value]));
  video.focus();
};
$('mic').onclick = () => { toggleMic(s); video.focus(); };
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
window.devisu.onMic((remote) => { if (s?.role === 'host') toggleMic(s, remote); });
window.devisu.onDisplaysChanged(() => { if (s?.role === 'host' && s.phase === 'live') refreshScreens(s); });
window.addEventListener('beforeunload', () => s?.pc?.close());

signal.listen(hostTopic(info.id), onHostMessage).catch((e) => console.warn('iscrizione', e));
showContacts();
showHome();
