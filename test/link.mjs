// Prove di cifratura, incontro e freno alle richieste. Non usano rete, mouse o finestre.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Handshake, Signal, Gate, newSid } from '../src/ui/link.js';

async function pair() {
  const viewer = await Handshake.create();
  const host = await Handshake.create();
  const commit = await viewer.commit();
  const v = await viewer.finish('viewer', host.pubText, host.nonceText);
  const h = await host.finish('host', viewer.pubText, viewer.nonceText, commit);
  return { viewer, host, v, h };
}

test('i due PC ottengono lo stesso codice e si leggono a vicenda', async () => {
  const { v, h } = await pair();
  assert.match(v.code, /^\d{6}$/);
  assert.equal(v.code, h.code);
  assert.equal((await h.box.open(await v.box.seal({ k: 'a' }))).k, 'a');
  assert.equal((await v.box.open(await h.box.seal({ k: 'b' }))).k, 'b');
});

test('chi si mette in mezzo produce codici diversi e non legge la sessione altrui', async () => {
  const viewer = await Handshake.create();
  const host = await Handshake.create();
  const evil = await Handshake.create();
  const v = await viewer.finish('viewer', evil.pubText, evil.nonceText);
  const h = await host.finish('host', evil.pubText, evil.nonceText, await evil.commit());
  assert.notEqual(v.code, h.code); // due codici casuali coincidono una volta su un milione
  assert.equal(await h.box.open(await v.box.seal({ k: 'x' })), null);
});

test('il codice dipende da ogni chiave e da ogni nonce', async () => {
  const viewer = await Handshake.create();
  const host = await Handshake.create();
  const codes = new Set();
  for (let i = 0; i < 20; i++) {
    const other = await Handshake.create();
    codes.add((await viewer.finish('viewer', host.pubText, other.nonceText)).code);
    codes.add((await viewer.finish('viewer', other.pubText, host.nonceText)).code);
  }
  assert.ok(codes.size >= 38, `solo ${codes.size} codici diversi su 40`);
});

test('chiave o nonce cambiati dopo il commit vengono rifiutati', async () => {
  const viewer = await Handshake.create();
  const host = await Handshake.create();
  const other = await Handshake.create();
  const commit = await viewer.commit();
  await assert.rejects(host.finish('host', other.pubText, viewer.nonceText, commit), /scambio alterato/);
  await assert.rejects(host.finish('host', viewer.pubText, other.nonceText, commit), /scambio alterato/);
  await assert.rejects(host.finish('host', viewer.pubText, viewer.nonceText, undefined), /scambio alterato/);
});

test('chiavi e nonce malformati vengono rifiutati', async () => {
  const h = await Handshake.create();
  const zeros = (n) => Buffer.alloc(n).toString('base64');
  await assert.rejects(h.finish('viewer', zeros(64), h.nonceText), /scambio non valido/);
  await assert.rejects(h.finish('viewer', h.pubText, zeros(15)), /scambio non valido/);
  await assert.rejects(h.finish('viewer', zeros(65), h.nonceText)); // lunghezza giusta, punto fuori dalla curva
  await assert.rejects(h.finish('viewer', undefined, h.nonceText));
});

test('messaggi ripetuti, alterati o rimandati al mittente danno null', async () => {
  const { v, h } = await pair();
  const msg = await v.box.seal({ k: 'offer' });
  assert.equal(await v.box.open(msg), null, 'rimandato al mittente');
  const bytes = Buffer.from(msg.c, 'base64');
  bytes[0] ^= 1;
  assert.equal(await h.box.open({ ...msg, c: bytes.toString('base64') }), null, 'alterato');
  assert.equal((await h.box.open(msg)).k, 'offer');
  assert.equal(await h.box.open(msg), null, 'ripetuto');
  assert.equal(await h.box.open({}), null, 'vuoto');
});

test('messaggi in ordine diverso sono comunque validi', async () => {
  const { v, h } = await pair();
  const [a, b] = [await v.box.seal({ k: 'a' }), await v.box.seal({ k: 'b' })];
  assert.equal((await h.box.open(b)).k, 'b');
  assert.equal((await h.box.open(a)).k, 'a');
});

test('identificativi di sessione nel formato atteso', () => {
  assert.match(newSid(), /^[0-9a-f]{32}$/);
  assert.notEqual(newSid(), newSid());
});

// Broker finto: basta quello che Signal usa davvero di mqtt.
function fakeBrokers(results) {
  const clients = [];
  globalThis.window = { mqtt: { connect() {
    const on = {};
    const c = {
      connected: true, sent: [], result: results[clients.length],
      on: (ev, fn) => { on[ev] = fn; },
      emit: (ev, ...a) => on[ev](...a),
      subscribe: (_, __, cb) => cb(c.result),
      unsubscribe() {},
      publish: (topic, data) => c.sent.push([topic, data]),
    };
    clients.push(c);
    return c;
  } } };
  return clients;
}
const bytes = (v) => new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v));

test('Signal: lo stesso messaggio da due broker vale una volta sola', async () => {
  const clients = fakeBrokers([null, null]);
  const signal = new Signal(['a', 'b'], () => {});
  const got = [];
  await signal.listen('t', (m) => got.push(m.t));
  signal.send('t', { t: 'req' });
  assert.equal(clients[0].sent[0][1], clients[1].sent[0][1]);
  for (const c of clients) c.emit('message', 't', bytes(c.sent[0][1]));
  assert.deepEqual(got, ['req']);
  signal.unlisten('t');
  clients[0].emit('message', 't', bytes({ t: 'dopo', m: '1' }));
  assert.deepEqual(got, ['req']);
});

test('Signal: messaggi malformati o troppo grandi vengono ignorati', async () => {
  const clients = fakeBrokers([null]);
  const signal = new Signal(['a'], () => {});
  const [c] = clients;
  const fn = mock.fn();
  await signal.listen('t', fn);
  for (const bad of ['non json', 'null', '3', '[]', '{"t":"req"}', '{"m":5}']) c.emit('message', 't', bytes(bad));
  c.emit('message', 't', bytes({ m: 'grande', x: 'x'.repeat(70000) }));
  assert.equal(fn.mock.callCount(), 0);
});

test('Signal: basta un broker funzionante, nessuno è un errore', async () => {
  fakeBrokers([new Error('no'), null]);
  await new Signal(['a', 'b'], () => {}).listen('t', () => {});
  fakeBrokers([new Error('no'), new Error('no')]);
  await assert.rejects(new Signal(['a', 'b'], () => {}).listen('t', () => {}));
});

test('Gate: la pausa cresce, ha un tetto e si azzera', () => {
  const g = new Gate();
  let now = 1_000_000;
  assert.equal(g.blocked(now), false);
  for (const pause of [5_000, 30_000, 120_000, 600_000, 600_000]) {
    g.refused(now);
    assert.equal(g.blocked(now + pause - 1), true);
    now += pause;
    assert.equal(g.blocked(now), false);
  }
  g.refused(now);
  g.reset();
  assert.equal(g.blocked(now), false);
  g.refused(now);
  assert.equal(g.until, now + 5_000);
});

test('Gate: dopo un\'ora tranquilla si riparte dalla pausa più breve', () => {
  const g = new Gate();
  g.refused(1_000_000);
  g.refused(1_010_000);
  const later = g.until + Gate.FORGET + 1;
  g.refused(later);
  assert.equal(g.until, later + 5_000);
});
