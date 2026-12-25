// Prove della rubrica su file temporanei.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Contacts } = require('../src/contacts');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devisu-rubrica-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'sotto', 'rubrica.json');
}

test('le voci restano dopo la riapertura, in ordine di nome', (t) => {
  const file = temp(t);
  const c = new Contacts(file);
  c.save({ id: '222222222', name: 'Ufficio 10' });
  c.save({ id: '333333333', name: 'Ufficio 2' });
  c.save({ id: '111111111', name: '  Papà   casa ' });
  const again = new Contacts(file);
  assert.deepEqual(again.list.map((x) => x.name), ['Papà casa', 'Ufficio 2', 'Ufficio 10']);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['rubrica.json']);
});

test('si cambiano nome e numero senza doppioni', (t) => {
  const c = new Contacts(temp(t));
  c.save({ id: '111111111', name: 'A' });
  c.save({ id: '222222222', name: 'B' });
  c.save({ old: '111111111', id: '111111111', name: 'A2' });
  c.save({ old: '111111111', id: '333333333', name: 'A3' });
  assert.deepEqual(c.list, [{ id: '333333333', name: 'A3' }, { id: '222222222', name: 'B' }]);
  assert.throws(() => c.save({ id: '222222222', name: 'C' }), /già in rubrica/);
  assert.throws(() => c.save({ old: '333333333', id: '222222222', name: 'C' }), /già in rubrica/);
  assert.equal(c.list.length, 2);
});

test('si eliminano le voci', (t) => {
  const file = temp(t);
  const c = new Contacts(file);
  c.save({ id: '111111111', name: 'A' });
  c.remove('999999999');
  assert.equal(c.list.length, 1);
  c.remove('111111111');
  assert.deepEqual(new Contacts(file).list, []);
});

test('voci non valide rifiutate, nomi lunghi accorciati', (t) => {
  const c = new Contacts(temp(t));
  for (const bad of [undefined, {}, { id: '12345678', name: 'A' }, { id: 111111111, name: 'A' }, { id: '111111111', name: '  ' }, { id: '111111111' }]) {
    assert.throws(() => c.save(bad), /non valida/);
  }
  c.save({ id: '111111111', name: 'x'.repeat(100) });
  assert.equal(c.list[0].name.length, 40);
});

test('una rubrica illeggibile viene messa da parte, voci rovinate saltate', (t) => {
  const file = temp(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  t.mock.method(console, 'error', () => {});
  fs.writeFileSync(file, '{ rotto');
  assert.deepEqual(new Contacts(file).list, []);
  assert.equal(fs.readFileSync(file + '.errato', 'utf8'), '{ rotto');
  fs.writeFileSync(file, JSON.stringify([null, 3, { id: 'x', name: 'A' }, { id: '111111111', name: 'Buona' }]));
  assert.deepEqual(new Contacts(file).list, [{ id: '111111111', name: 'Buona' }]);
});

test('se la scrittura fallisce la rubrica in memoria non cambia', (t) => {
  const c = new Contacts(temp(t));
  c.save({ id: '111111111', name: 'A' });
  t.mock.method(fs, 'writeFileSync', () => { throw new Error('disco pieno'); });
  assert.throws(() => c.save({ id: '222222222', name: 'B' }), /disco pieno/);
  assert.equal(c.list.length, 1);
});
