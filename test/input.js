// Prova reale di tastiera e clic: apre una finestra propria e controlla che cosa riceve.
// Se la finestra non ha il fuoco non invia nulla, per non scrivere altrove.
const { app, BrowserWindow, screen } = require('electron');
const path = require('node:path');
const os = require('node:os');
const input = require('../src/input');

app.setPath('userData', path.join(os.tmpdir(), 'devisu-input-test'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { console.error('ERRORE tempo scaduto'); input.releaseAll(); app.exit(1); }, 20000);

app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 500, height: 300, alwaysOnTop: true });
  await w.loadURL('data:text/html,<textarea style="position:fixed;inset:0;width:100%;height:100%"></textarea>');
  const js = (c) => w.webContents.executeJavaScript(c);
  await js(`window.got=[];for(const t of ['mousedown','mouseup','wheel','keydown','keyup'])addEventListener(t,e=>got.push([t,e.code??e.button,e.deltaY,e.ctrlKey]),true);0`);
  const back = screen.getCursorScreenPoint();
  const d = screen.getPrimaryDisplay();
  input.setArea(screen.dipToScreenRect(null, d.bounds));
  const b = w.getContentBounds();
  const at = [(b.x + b.width / 2 - d.bounds.x) / d.bounds.width, (b.y + b.height / 2 - d.bounds.y) / d.bounds.height];
  input.handle(['b', 0, 1, ...at]); // il clic nella nostra finestra, in primo piano, le dà il fuoco
  input.handle(['b', 0, 0, ...at]);
  await sleep(400);
  let ok = w.isFocused();
  const guard = (msg) => { if (w.isFocused()) input.handle(msg); else ok = false; };
  if (ok) {
    guard(['w', 0, 120]);
    for (const [code, down] of [['KeyC', 1], ['KeyC', 0], ['ShiftLeft', 1], ['KeyA', 1], ['KeyA', 0], ['ShiftLeft', 0],
      ['Digit1', 1], ['Digit1', 0], ['ArrowLeft', 1], ['ArrowLeft', 0], ['KeyB', 1], ['KeyB', 0], ['ControlLeft', 1]]) guard(['k', code, down]);
    guard(['up']); // deve rilasciare Ctrl
    guard(['k', 'KeyD', 1]); guard(['k', 'KeyD', 0]);
    guard(['k', '__proto__', 1]); guard(['m', 'x', null]); guard('spazzatura'); // ignorati
    await sleep(400);
  }
  const text = await js('document.querySelector("textarea").value');
  const got = await js('got');
  const has = (t, v) => got.some((g) => g[0] === t && g[1] === v);
  const checks = {
    'finestra a fuoco': ok,
    'testo digitato': text === 'cAbd1',
    'clic sinistro': has('mousedown', 0) && has('mouseup', 0),
    'rotella verso il basso': got.some((g) => g[0] === 'wheel' && g[2] > 0),
    'Ctrl rilasciato': has('keyup', 'ControlLeft'),
  };
  input.releaseAll();
  input.handle(['m', (back.x - d.bounds.x) / d.bounds.width, (back.y - d.bounds.y) / d.bounds.height]);
  for (const [k, v] of Object.entries(checks)) console.log(v ? 'ok    ' : 'ERRORE', k, k === 'testo digitato' ? JSON.stringify(text) : '');
  app.exit(Object.values(checks).every(Boolean) ? 0 : 1);
});
