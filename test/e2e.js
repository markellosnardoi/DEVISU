// Prova completa con due istanze vere su questo PC, attraverso i broker pubblici.
// Muove il puntatore per un istante e poi lo rimette dov'era. Uso: npm test [-- exe]
// Due parti indipendenti (richiesta, sessione) girano in parallelo, ognuna con le sue istanze.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const POINT = koffi.struct('POINT', { x: 'int32', y: 'int32' });
const GetCursorPos = user32.func('bool __stdcall GetCursorPos(_Out_ POINT *p)');
const SetCursorPos = user32.func('bool __stdcall SetCursorPos(int x, int y)');
user32.func('bool __stdcall SetProcessDpiAwarenessContext(intptr_t ctx)')(-4); // pixel fisici, come l'app
const cursor = () => { const p = {}; GetCursorPos(p); return p; };

const PART = process.env.E2E_PART;
const exe = process.argv[2] || require('electron');
const args = process.argv[2] ? [] : [path.join(__dirname, '..')];
const root = PART && fs.mkdtempSync(path.join(os.tmpdir(), 'devisu-e2e-'));
const shots = process.env.SHOTS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = [];
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok    ' : 'ERRORE'} ${name} ${extra}`); };

async function until(fn, ms = 15000, what = '') {
  const t = Date.now();
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
    if (Date.now() - t > ms) throw new Error('tempo scaduto: ' + what);
    await sleep(100);
  }
}

async function attach(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, ko) => { ws.onopen = ok; ws.onerror = ko; });
  let n = 0;
  const wait = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) { wait.get(m.id)(m); wait.delete(m.id); }
    else if (m.method === 'Runtime.exceptionThrown') console.log('  eccezione:', m.params.exceptionDetails.exception?.description);
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type !== 'log') console.log('  console:', ...m.params.args.map((a) => a.value || a.description));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') console.log('  log:', m.params.entry.text);
  };
  const cdp = (method, params = {}) => new Promise((ok) => { wait.set(++n, ok); ws.send(JSON.stringify({ id: n, method, params })); });
  await cdp('Runtime.enable');
  await cdp('Log.enable');
  const js = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description);
    return r.result.result.value;
  };
  const shot = async (name) => {
    if (!shots) return;
    const r = await cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(r.result.data, 'base64'));
  };
  return {
    cdp, js, shot,
    text: (id) => js(`document.getElementById('${id}').textContent`),
    shown: (id) => js(`document.getElementById('${id}').getClientRects().length > 0`),
    click: (id) => js(`document.getElementById('${id}').click()`),
  };
}

async function start(name, port) {
  const p = spawn(exe, [...args, `--remote-debugging-port=${port}`], {
    env: { ...process.env, DEVISU_PROFILE: path.join(root, name) }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  p.stderr.on('data', (d) => { if (/Error|errato/.test(d)) console.log(`  [${name}]`, String(d).trim()); });
  procs.push(p);
  const targets = () => fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json());
  const page = await until(async () => (await targets()).find((t) => t.url.endsWith('index.html')), 40000, 'avvio ' + name);
  const c = await attach(page);
  c.targets = targets;
  await until(async () => (await c.text('net')).startsWith('Pronto'), 20000, 'rete ' + name);
  return c;
}

async function dial(viewer, number) {
  await viewer.js(`document.getElementById('peer-id').value = '${number}'; document.getElementById('call').requestSubmit()`);
}

async function richiesta() {
  const [host, viewer] = await Promise.all([start('host', 9411), start('viewer', 9412)]);
  const number = (await host.text('my-id')).replace(/ /g, '');
  check('numero di 9 cifre', /^\d{9}$/.test(number));
  await host.shot('home');

  await dial(viewer, number);
  await until(() => host.shown('mine-ask'), 15000, 'richiesta');
  const [a, b] = [await host.text('ask-code'), await viewer.text('calling-code')];
  check('codici di conferma uguali', a === b && /^\d{3} \d{3}$/.test(a));
  check('il fuoco è su Rifiuta', await host.js('document.activeElement.id') === 'reject');
  await Promise.all([host.shot('richiesta'), viewer.shot('attesa')]);
  await host.click('reject');
  await until(async () => (await viewer.text('error')).includes('rifiutata'), 8000, 'rifiuto');
  check('rifiuto comunicato', true);

  await sleep(1600);
  await dial(viewer, number === '100000001' ? '100000002' : '100000001');
  await until(async () => (await viewer.text('error')).startsWith('Nessuna risposta'), 13000, 'numero assente');
  check('numero assente segnalato', true);
}

async function sessione() {
  const [host, viewer] = await Promise.all([start('host', 9421), start('viewer', 9422)]);
  const number = (await host.text('my-id')).replace(/ /g, '');

  const live = async (control) => {
    await sleep(1600); // intervallo minimo fra due richieste
    await dial(viewer, number);
    await until(() => host.shown('mine-ask'), 15000, 'richiesta');
    await host.js(`document.getElementById('ask-control').checked = ${control}`);
    const t = Date.now();
    await host.click('accept');
    await until(() => viewer.js(`document.getElementById('video').videoWidth`), 25000, 'video');
    return Date.now() - t;
  };
  const drive = (x, y) => viewer.js(`(() => {
    const v = document.getElementById('video'), r = v.getBoundingClientRect();
    const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight), w = v.videoWidth * k, h = v.videoHeight * k;
    v.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + (r.width - w) / 2 + w * ${x}, clientY: r.top + (r.height - h) / 2 + h * ${y} }));
  })()`);

  const ms = await live(true);
  const size = await viewer.js(`(v => v.videoWidth + 'x' + v.videoHeight)(document.getElementById('video'))`);
  check('video ricevuto', true, `${size}, primo fotogramma dopo ${ms} ms`);
  check('barra visibile su chi condivide', (await host.targets()).some((t) => t.url.includes('bar.html')));
  await sleep(1500);
  const tools = await viewer.js(`document.getElementById('tools').getBoundingClientRect().height`);
  check('barra strumenti visibile', tools > 30);

  const before = cursor();
  await drive(0.25, 0.25);
  await sleep(400);
  const p1 = cursor();
  await drive(0.5, 0.5);
  await sleep(400);
  const p2 = cursor();
  SetCursorPos(before.x, before.y);
  const [w, h] = size.split('x').map(Number);
  check('il mouse segue', Math.abs(p2.x - p1.x - w / 4) < 4 && Math.abs(p2.y - p1.y - h / 4) < 4, JSON.stringify([p1, p2]));

  const f0 = await viewer.js(`document.getElementById('video').getVideoPlaybackQuality().totalVideoFrames`);
  await sleep(3000);
  const f1 = await viewer.js(`document.getElementById('video').getVideoPlaybackQuality().totalVideoFrames`);
  console.log(`       fotogrammi al secondo: ${((f1 - f0) / 3).toFixed(1)} (dipende da quanto cambia lo schermo)`);

  await viewer.click('hangup');
  await until(() => host.shown('mine-idle'), 8000, 'chiusura');
  await until(async () => !(await host.targets()).some((t) => t.url.includes('bar.html')), 5000, 'barra chiusa');
  check('disconnessione da chi guarda', await viewer.shown('call'));

  await live(false);
  await sleep(500);
  const q1 = cursor();
  await drive(0.1, 0.9);
  // anche se il comando arriva fino al processo principale di chi condivide, va ignorato
  await host.js(`window.devisu.input(['m', 0.1, 0.9])`);
  await sleep(400);
  const q2 = cursor();
  check('sola visione: mouse ignorato', q1.x === q2.x && q1.y === q2.y);
  const bar = await attach((await host.targets()).find((t) => t.url.includes('bar.html')));
  await bar.shot('barra');
  await bar.click('stop');
  await until(() => viewer.shown('call'), 8000, 'interruzione');
  check('Interrompi dalla barra', (await viewer.text('error')).length > 0, await viewer.text('error'));
}

const stopAll = () => { for (const p of procs) p.kill(); };
if (!PART) {
  Promise.all(['richiesta', 'sessione'].map((part) => new Promise((ok) => {
    const p = spawn(process.execPath, [__filename, ...process.argv.slice(2)], { env: { ...process.env, E2E_PART: part } });
    let out = '';
    p.stdout.on('data', (x) => { out += x; });
    p.stderr.on('data', (x) => { out += x; });
    p.on('close', (code) => { console.log(`== ${part}\n${out}`); ok(code); });
  }))).then((codes) => process.exit(codes.some(Boolean) ? 1 : 0));
} else {
  const limit = setTimeout(() => { console.error('ERRORE oltre 80 secondi'); stopAll(); process.exit(1); }, 80000);
  ({ richiesta, sessione })[PART]().catch((e) => { failed++; console.error('ERRORE', e.message); }).finally(async () => {
    clearTimeout(limit);
    stopAll();
    await sleep(1000);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    console.log(failed ? `${failed} errori` : 'tutto a posto');
    process.exit(failed ? 1 : 0);
  });
}
