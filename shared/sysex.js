// The cajon's SysEx protocol (FSD §16) and parameters (§12). No browser needed: also tested in Node.

export const PROTOCOL_VERSION = 1;
export const ID = {
  requestAll: 0x50, save: 0x51, load: 0x52, resetDefaults: 0x53, calibrate: 0x55, deviceInfo: 0x56,
  hitMonitor: 0x57, diagnostics: 0x59, clearDiagnostics: 0x5a, hallLevels: 0x5b, hitReport: 0x60,
};
export const CHANNELS = ['H0', 'H1', 'H2', 'P0', 'P1', 'P2']; // as numbered in a hit report
export const RESET_REASONS = ['power-on', 'software', 'watchdog', 'watchdog', 'crash', 'low voltage', 'other'];
const ABNORMAL = [2, 3, 4, 5];

export const message = (id, ...data) => [0xf0, 0x7d, id, ...data, 0xf7];
export const paramMessage = (id, value) => message(id, (value >> 7) & 0x7f, value & 0x7f);

// Exponents travel as value * 3276.6, rounded down.
const EXP_SCALE = 3276.6;
export const encodeExponent = (e) => Math.floor(e * EXP_SCALE + 1e-6);
export const decodeExponent = (wire) => wire / EXP_SCALE;

const PIEZO = [
  ['thr', 0x00, 1, 4094], ['max', 0x03, 2, 4095], ['exp', 0x06, 0, 16383], ['win', 0x20, 1, 10],
  ['msk', 0x23, 0, 100], ['rtp', 0x26, 0, 100], ['rth', 0x29, 1, 200], ['hpf', 0x2c, 0, 400],
  ['nfm', 0x2f, 0, 100], ['xtk', 0x32, 0, 100], ['note', 0x3b, 0, 127],
];
const HALL = [['hit', 0x10, 1, 4095], ['rel', 0x13, 1, 4095], ['exp', 0x16, 0, 16383], ['mut', 0x35, 0, 1], ['note', 0x38, 0, 127],
  ['peak', 0x42, 1, 4095]];

// One entry per parameter: { id, name, channel: 'P0', min, max }, in the order the cajon sends them.
// The MIDI channel is the whole cajon's.
export const PARAMS = [['P', PIEZO], ['H', HALL]]
  .flatMap(([kind, table]) => table.flatMap(([name, first, min, max]) =>
    [0, 1, 2].map((n) => ({ id: first + n, name, channel: kind + n, min, max }))))
  .map((p) => (p.name === 'mut' && p.channel === 'H2' ? { ...p, max: 3 } : p)) // the sum of 1, the cajon, and 2, the Hats
  .concat({ id: 0x3e, name: 'channel', channel: 'MIDI', min: 1, max: 16 },
    { id: 0x40, name: 'mtc', channel: 'H2', min: 1, max: 4095 }, { id: 0x41, name: 'mth', channel: 'H2', min: 1, max: 4095 },
    { id: 0x45, name: 'mtl', channel: 'P0', min: 0, max: 100 }, { id: 0x46, name: 'mtl', channel: 'P1', min: 0, max: 100 })
  .sort((a, b) => a.id - b.id);
export const paramById = new Map(PARAMS.map((p) => [p.id, p]));
export const paramId = (channel, name) => PARAMS.find((p) => p.channel === channel && p.name === name).id;

// The nearest wire value the cajon accepts, given its other values: `current(id)`.
export function clamp(id, value, current) {
  const p = paramById.get(id);
  let { min, max } = p;
  const other = (name) => current(paramId(p.channel, name));
  if (p.name === 'thr') max = other('max') - 1;
  if (p.name === 'max') min = other('thr') + 1;
  if (p.name === 'rel') max = other('hit');
  if (p.name === 'hit') min = other('rel');
  const v = Math.min(max, Math.max(min, Math.round(value)));
  return p.name === 'hpf' && v > 0 && v < 20 ? (v < 10 ? 0 : 20) : v; // off, or 20 Hz and up
}

// What a message from the cajon says, or null if it is none of ours.
export function parse(bytes) {
  const n = bytes.length;
  if (n < 4 || bytes[0] !== 0xf0 || bytes[1] !== 0x7d || bytes[n - 1] !== 0xf7) return null;
  const id = bytes[2], d = bytes.slice(3, n - 1);
  if (paramById.has(id) && d.length === 2) return { type: 'param', id, value: (d[0] << 7) | d[1] };
  if (id === ID.deviceInfo && d.length === 4) return { type: 'info', firmware: `${d[0]}.${d[1]}.${d[2]}`, protocol: d[3] };
  if (id === ID.hitReport && d.length === 4)
    return { type: 'hit', channel: CHANNELS[d[0]], peak: (d[1] << 7) | d[2], velocity: d[3] };
  if (id === ID.hallLevels && d.length === 6) // how far H0, H1 and H2 are pressed
    return { type: 'levels', levels: [0, 2, 4].map((i) => (d[i] << 7) | d[i + 1]) };
  if (id === ID.diagnostics && d.length === 4)
    return {
      type: 'diagnostics', reason: RESET_REASONS[d[0]] ?? 'other', abnormal: ABNORMAL.includes(d[0]),
      count: (d[1] << 7) | d[2], dump: d[3] === 1,
    };
  return null;
}
