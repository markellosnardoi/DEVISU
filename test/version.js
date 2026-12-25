// La versione dell'app deve avere le sue novità, ed essere la prima dell'elenco.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const pkg = require('../package.json');

test('CHANGELOG.md descrive la versione corrente e finisce nell\'eseguibile', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
  const versions = [...text.matchAll(/^## (\d+\.\d+\.\d+) \(.+\)$/gm)].map((m) => m[1]);
  assert.equal(versions[0], pkg.version, 'manca la voce per la versione di package.json');
  assert.equal(new Set(versions).size, versions.length);
  assert.ok(pkg.build.files.includes('CHANGELOG.md'));
});
