// KeyboardEvent.code -> scancode (set 1). 0xE0xx = tasto esteso.
// Si trasmette il tasto fisico: il carattere lo decide il layout del PC controllato.
const SCANCODES = {
  Escape: 0x01, Minus: 0x0c, Equal: 0x0d, Backspace: 0x0e, Tab: 0x0f,
  BracketLeft: 0x1a, BracketRight: 0x1b, Enter: 0x1c, ControlLeft: 0x1d,
  Semicolon: 0x27, Quote: 0x28, Backquote: 0x29, ShiftLeft: 0x2a, Backslash: 0x2b,
  Comma: 0x33, Period: 0x34, Slash: 0x35, ShiftRight: 0x36, NumpadMultiply: 0x37,
  AltLeft: 0x38, Space: 0x39, CapsLock: 0x3a, NumLock: 0x45, ScrollLock: 0x46,
  Numpad7: 0x47, Numpad8: 0x48, Numpad9: 0x49, NumpadSubtract: 0x4a,
  Numpad4: 0x4b, Numpad5: 0x4c, Numpad6: 0x4d, NumpadAdd: 0x4e,
  Numpad1: 0x4f, Numpad2: 0x50, Numpad3: 0x51, Numpad0: 0x52, NumpadDecimal: 0x53,
  IntlBackslash: 0x56, F11: 0x57, F12: 0x58, F24: 0x76,
  NumpadEnter: 0xe01c, ControlRight: 0xe01d, NumpadDivide: 0xe035, PrintScreen: 0xe037, AltRight: 0xe038,
  Home: 0xe047, ArrowUp: 0xe048, PageUp: 0xe049, ArrowLeft: 0xe04b, ArrowRight: 0xe04d,
  End: 0xe04f, ArrowDown: 0xe050, PageDown: 0xe051, Insert: 0xe052, Delete: 0xe053,
  MetaLeft: 0xe05b, MetaRight: 0xe05c, ContextMenu: 0xe05d,
};
[...'1234567890'].forEach((c, i) => { SCANCODES['Digit' + c] = 0x02 + i; });
[...'QWERTYUIOP'].forEach((c, i) => { SCANCODES['Key' + c] = 0x10 + i; });
[...'ASDFGHJKL'].forEach((c, i) => { SCANCODES['Key' + c] = 0x1e + i; });
[...'ZXCVBNM'].forEach((c, i) => { SCANCODES['Key' + c] = 0x2c + i; });
for (let i = 0; i < 10; i++) SCANCODES['F' + (i + 1)] = 0x3b + i;

module.exports = { SCANCODES };
