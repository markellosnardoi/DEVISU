// Rendez-vous fra i due PC. I broker MQTT sono pubblici: chiunque può leggere o alterare
// ciò che passa. Perciò:
//  1. scambio di chiavi ECDH effimere, con impegno (commit) sulla chiave di chi chiama;
//  2. codice di conferma a 6 cifre derivato da chiavi e nonce: se qualcuno si mette in mezzo,
//     i codici sui due PC non coincidono;
//  3. tutto il resto (nomi, indirizzi IP, impronte WebRTC) è cifrato con AES-GCM.
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');
const concat = (...parts) => new Uint8Array(parts.flatMap((p) => [...new Uint8Array(p)]));
const sha = async (...parts) => new Uint8Array(await crypto.subtle.digest('SHA-256', concat(...parts)));

export const newSid = () => hex(rand(16));
// v2: anche chi chiama conferma il codice. Le versioni v1 non si incontrano con queste.
export const hostTopic = (id) => `devisu/v2/${id}`;
export const viewerTopic = (sid) => `devisu/v2/s/${sid}`;

// Freno alle richieste indesiderate. Chi chiama è anonimo, quindi la pausa vale per tutti:
// cresce a ogni richiesta mostrata e non accettata, e si azzera quando se ne accetta una.
export class Gate {
  static PAUSES = [5_000, 30_000, 120_000, 600_000];
  static FORGET = 3_600_000;

  constructor() { this.reset(); }

  reset() { this.count = 0; this.until = 0; }

  refused(now) {
    if (now - this.until > Gate.FORGET) this.count = 0;
    this.until = now + Gate.PAUSES[Math.min(this.count++, Gate.PAUSES.length - 1)];
  }

  blocked(now) { return now < this.until; }
}

export class Signal {
  constructor(brokers, onState) {
    this.handlers = new Map();
    this.seen = new Set();
    this.clients = brokers.map((url) => {
      const c = window.mqtt.connect(url, { timerVariant: 'native', reconnectPeriod: 3000, connectTimeout: 8000, keepalive: 30 });
      c.on('connect', () => onState(this.online));
      c.on('close', () => onState(this.online));
      c.on('error', (e) => console.warn(url, e.message));
      c.on('message', (topic, data) => this.#receive(topic, data));
      return c;
    });
  }

  get online() { return this.clients.some((c) => c.connected); }

  // Lo stesso messaggio arriva da più broker: vale il primo.
  #receive(topic, data) {
    if (data.length > 65536) return;
    let msg;
    try { msg = JSON.parse(dec.decode(data)); } catch { return; }
    if (!msg || typeof msg !== 'object' || typeof msg.m !== 'string' || this.seen.has(msg.m)) return;
    this.seen.add(msg.m);
    if (this.seen.size > 1000) this.seen.delete(this.seen.values().next().value);
    this.handlers.get(topic)?.(msg);
  }

  // Si risolve quando almeno un broker ha confermato l'iscrizione.
  listen(topic, fn) {
    this.handlers.set(topic, fn);
    return Promise.any(this.clients.map((c) => new Promise((ok, ko) => {
      c.subscribe(topic, { qos: 1 }, (e) => (e ? ko(e) : ok()));
    })));
  }

  unlisten(topic) {
    this.handlers.delete(topic);
    for (const c of this.clients) c.unsubscribe(topic, () => {});
  }

  send(topic, msg) {
    const data = JSON.stringify({ ...msg, m: hex(rand(8)) });
    for (const c of this.clients) if (c.connected) c.publish(topic, data, { qos: 1 }, () => {});
  }
}

export class Handshake {
  static async create() {
    const h = new Handshake();
    h.keys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    h.pub = new Uint8Array(await crypto.subtle.exportKey('raw', h.keys.publicKey));
    h.nonce = rand(16);
    return h;
  }

  get pubText() { return b64(this.pub); }
  get nonceText() { return b64(this.nonce); }
  async commit() { return b64(await sha(this.pub, this.nonce)); }

  // role: 'host' | 'viewer'. Il host passa anche il commit ricevuto all'inizio.
  async finish(role, peerPubText, peerNonceText, commit) {
    const peerPub = unb64(peerPubText);
    const peerNonce = unb64(peerNonceText);
    if (peerPub.length !== 65 || peerNonce.length !== 16) throw new Error('scambio non valido');
    if (role === 'host' && b64(await sha(peerPub, peerNonce)) !== commit) throw new Error('scambio alterato');
    const peerKey = await crypto.subtle.importKey('raw', peerPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: peerKey }, this.keys.privateKey, 256);
    const transcript = role === 'viewer'
      ? concat(this.pub, peerPub, this.nonce, peerNonce)
      : concat(peerPub, this.pub, peerNonce, this.nonce);
    const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
    const salt = await sha(transcript);
    const derive = (dir) => crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('devisu ' + dir) },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    );
    const toHost = await derive('viewer->host');
    const toViewer = await derive('host->viewer');
    const code = new DataView((await sha(enc.encode('devisu codice'), transcript)).buffer).getUint32(0) % 1_000_000;
    return {
      code: String(code).padStart(6, '0'),
      box: role === 'host' ? new Box(toViewer, toHost) : new Box(toHost, toViewer),
    };
  }
}

class Box {
  constructor(out, inn) { this.out = out; this.inn = inn; this.seq = 0; this.got = new Set(); }

  async seal(obj) {
    const iv = rand(12);
    const data = enc.encode(JSON.stringify({ n: this.seq++, ...obj }));
    return { iv: b64(iv), c: b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.out, data)) };
  }

  // null se il messaggio è falso o ripetuto.
  async open(msg) {
    try {
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(msg.iv) }, this.inn, unb64(msg.c));
      const obj = JSON.parse(dec.decode(plain));
      if (this.got.has(obj.n)) return null;
      this.got.add(obj.n);
      return obj;
    } catch { return null; }
  }
}
