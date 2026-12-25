// Inietta mouse e tastiera in Windows tramite SendInput.
const koffi = require('koffi');
const { SCANCODES } = require('./keys');

const user32 = koffi.load('user32.dll');
const MOUSEINPUT = koffi.struct('MOUSEINPUT', {
  dx: 'int32', dy: 'int32', mouseData: 'int32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t',
});
const KEYBDINPUT = koffi.struct('KEYBDINPUT', {
  wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t',
});
const INPUT_UNION = koffi.union('INPUT_UNION', { mi: MOUSEINPUT, ki: KEYBDINPUT });
const INPUT = koffi.struct('INPUT', { type: 'uint32', u: INPUT_UNION });
const SendInput = user32.func('uint32 __stdcall SendInput(uint32 n, INPUT *inputs, int size)');
const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int index)');
const SIZE = koffi.sizeof(INPUT);

const MOVE = 0x0001, ABSOLUTE = 0x8000, VIRTUALDESK = 0x4000, WHEEL = 0x0800, HWHEEL = 0x1000;
const KEYUP = 0x0002, SCANCODE = 0x0008, EXTENDED = 0x0001;
// indice = MouseEvent.button del browser: [premi, rilascia, dato]
const BUTTONS = [[0x02, 0x04, 0], [0x20, 0x40, 0], [0x08, 0x10, 0], [0x80, 0x100, 1], [0x80, 0x100, 2]];

const downKeys = new Set();
const downButtons = new Set();
let area = null; // rettangolo dello schermo condiviso, in pixel fisici

const mouse = (dwFlags, mouseData = 0, dx = 0, dy = 0) =>
  SendInput(1, [{ type: 0, u: { mi: { dx, dy, mouseData, dwFlags, time: 0, dwExtraInfo: 0 } } }], SIZE);

function key(code, down) {
  const sc = SCANCODES[code];
  if (sc === undefined) return;
  const dwFlags = SCANCODE | (sc & 0xe000 ? EXTENDED : 0) | (down ? 0 : KEYUP);
  SendInput(1, [{ type: 1, u: { ki: { wVk: 0, wScan: sc & 0xff, dwFlags, time: 0, dwExtraInfo: 0 } } }], SIZE);
  if (down) downKeys.add(code); else downKeys.delete(code);
}

function move(x, y) {
  if (!area) return;
  const [vx, vy, vw, vh] = [76, 77, 78, 79].map((i) => GetSystemMetrics(i));
  const px = area.x + Math.min(1, Math.max(0, x)) * (area.width - 1);
  const py = area.y + Math.min(1, Math.max(0, y)) * (area.height - 1);
  mouse(MOVE | ABSOLUTE | VIRTUALDESK, 0,
    Math.round(((px - vx) * 65535) / (vw - 1)), Math.round(((py - vy) * 65535) / (vh - 1)));
}

function button(n, down) {
  const b = BUTTONS[n];
  if (!b) return;
  mouse(down ? b[0] : b[1], b[2]);
  if (down) downButtons.add(n); else downButtons.delete(n);
}

function releaseAll() {
  for (const k of [...downKeys]) key(k, false);
  for (const b of [...downButtons]) button(b, false);
}

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const wheelStep = (v) => Math.round(Math.max(-1200, Math.min(1200, v)));

// I messaggi arrivano dall'altro PC: si accetta solo ciò che ha la forma attesa.
function handle(msg) {
  if (!Array.isArray(msg)) return;
  const [t, a, b, c, d] = msg;
  if (t === 'm' && num(a) && num(b)) move(a, b);
  else if (t === 'b' && num(a) && num(c) && num(d)) {
    move(c, d);
    if (area || !b) button(a, !!b); // schermo scollegato: non cliccare dove capita
  }
  else if (t === 'w' && num(a) && num(b)) {
    if (b) mouse(WHEEL, wheelStep(-b));
    if (a) mouse(HWHEEL, wheelStep(a));
  } else if (t === 'k' && typeof a === 'string' && Object.hasOwn(SCANCODES, a)) key(a, !!b);
  else if (t === 'up') releaseAll();
}

module.exports = { handle, releaseAll, setArea: (r) => { area = r; } };
