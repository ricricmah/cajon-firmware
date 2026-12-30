// Tunes the cajon over USB while it is played (FSD §22.2).
import { Link } from './link.js';
import { apply, LISTS, matches, Presets, READY, take } from './presets.js';
import { connectedPorts, isCajon } from '../shared/ports.js';
import {
  CHANNELS, clamp, decodeExponent, encodeExponent, ID, message, paramById, paramId, paramMessage, PARAMS, parse,
  PROTOCOL_VERSION,
} from '../shared/sysex.js';

const $ = (id) => document.getElementById(id);
function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

// --- What is on the page ----------------------------------------------------
// Laid out as the instruments are around the player.
const CARDS = [
  ['P1', 'Hat', 'left unit, CHC'], ['P2', 'Cajon', 'front'], ['P0', 'Hat', 'right unit, HC'],
  ['H1', 'Qastanet', 'left unit, CHC'], ['H2', 'Gastanet', 'the pedal'], ['H0', 'Qastanet', 'right unit, HC'],
];
const NAME = Object.fromEntries(CARDS.map(([c, name, where]) => [c, name + (/unit/.test(where) ? `, ${where.split(' ')[0]}` : '')]));

const plain = { toWire: (v) => v, fromWire: (w) => w, step: 1 };
const exponent = { toWire: (v) => encodeExponent(Math.min(5, Math.max(0, v))), fromWire: (w) => Math.round(decodeExponent(w) * 100) / 100, step: 0.05 };
const tenths = { toWire: (v) => Math.round(v * 10), fromWire: (w) => w / 10, step: 0.1 };
const curve = { ...exponent, label: 'Loudness curve', hint: 'Below 1, soft hits sound louder. Above 1, they sound softer.' };
const PIEZO_MAIN = {
  thr: { ...plain, log: true, label: 'Softest hit', hint: 'Lower catches softer taps, but also more vibration.' },
  max: { ...plain, log: true, label: 'Hardest hit', hint: 'From this strength up, a hit plays at full loudness.' },
  exp: curve,
};
const HAT_MAIN = {
  ...PIEZO_MAIN,
  mtl: { ...plain, label: 'Metal filter', unit: '%', hint: 'Keeps the Hat silent when only the jingles or the cabasa ring. Lower filters more, 0 is off. Raise it if hits with a nail or a stick go missing.' },
};
const PIEZO_FINE = {
  msk: { ...plain, label: 'Pause after a hit', unit: 'ms', hint: 'Nothing plays again for this long.' },
  rtp: { ...plain, label: 'Double-hit guard', unit: '%', hint: 'A new hit must be stronger than this share of the last one. Raise it if one hit plays twice.' },
  rth: { ...plain, label: 'Guard fades by half in', unit: 'ms', hint: 'Shorter lets fast soft strokes through sooner.' },
  xtk: { ...plain, label: 'Quiets the other pads', unit: '%', hint: 'After a hit here, weaker shaking of the other pads is ignored up to this share. 0 is off.' },
  nfm: { ...tenths, label: 'Noise margin', unit: '×', hint: 'How far a hit must stand out from background noise. 0 is off.' },
  win: { ...plain, label: 'Measuring time', unit: 'ms', hint: 'Longer judges loudness better, but the note comes later.' },
  hpf: { ...plain, label: 'Rumble filter', unit: 'Hz', hint: 'Ignores vibration slower than this. 0 is off; otherwise 20 or more.' },
};
const HALL_MAIN = {
  hit: { ...plain, log: true, label: 'Press starts at', hint: 'From this depth on, the press is timed: the faster it closes, the louder. Too slow plays nothing (Qastanet 0.2 s, Gastanet 0.4 s). Keep it well below "Plays at".' },
  peak: { ...plain, log: true, fine: true, label: 'Plays at', hint: 'The note sounds here, just before fully closed. Calibrate sets it. Lower plays earlier; a little too high and it stays silent.' },
  rel: { ...plain, log: true, label: 'Let go at', hint: 'The note stops when it comes back up to here. Never above "Press starts at".' },
  exp: { ...curve, hint: 'Below 1, slow presses sound louder. Above 1, they sound softer.' },
  mut: { box: 1, label: 'Mute the Hat', hint: 'On: the Hat of the same unit stays silent while you close this Qastanet. Off: both sound.' },
};
const upTo = { ...plain, log: true, label: 'Up to strength' };
const GASTANET_MAIN = {
  ...HALL_MAIN,
  mut: { box: 1, label: 'Mute the cajon', hint: 'On: just after a Gastanet note the cajon front stays silent, unless you hit it harder than this:' },
  mtc: { ...upTo, hint: 'The Gastanet alone shakes it by up to about 160. "Show hits" tells the strength.' },
  hats: { param: 'mut', box: 2, label: 'Mute the Hats', hint: 'On: just after a Gastanet note both Hats stay silent, unless you hit them harder than this:' },
  mth: { ...upTo, hint: 'The Gastanet alone shakes them by up to about 150.' },
};

// The values a slider stops at, in the cajon's own numbers.
function stops(p, spec) {
  if (p.name === 'hpf') return [0, ...Array.from({ length: 381 }, (_, i) => 20 + i)];
  if (p.name === 'exp') return Array.from({ length: 101 }, (_, i) => encodeExponent(i / 20));
  const next = (v) => {
    if (spec.fine && v >= 600 && v < 1100) return v + 2; // where flaps and pedal close
    const w = spec.log ? Math.max(v + 1, Math.round(v * 1.04)) : v + 1;
    return spec.fine && v < 600 ? Math.min(w, 600) : w;
  };
  const out = [];
  for (let v = p.min; v < p.max; v = next(v)) out.push(v);
  return [...out, p.max];
}
const nearest = (list, v) => list.reduce((best, s, i) => (Math.abs(s - v) < Math.abs(list[best] - v) ? i : best), 0);
// Where a strength lies on the strip, in %: where the two sliders under it would have it.
const STRENGTHS = stops({ min: 1, max: 4095 }, { log: true });
const place = (v) => (100 * nearest(STRENGTHS, v)) / (STRENGTHS.length - 1);
// The same for how far a Qastanet or the Gastanet is pressed: evenly, and as long as its `peak` needs.
const LENGTHS = [1000, 1500, 2000, 3000, 4095]; // in steps, or moving `peak` would not move its end of the coloured part
const depth = (channel, v) => {
  const peak = current(paramId(channel, 'peak'));
  return Math.min(100, (100 * v) / (LENGTHS.find((l) => l > peak * 1.04) ?? 4095));
};

// --- State ------------------------------------------------------------------
let link = null;             // to the cajon, null = not connected
let input = null, output = null, access = null;
const device = new Map();    // id -> value the cajon last reported
const wanted = new Map();    // id -> value asked for and not yet answered
const unanswered = new Map(); // id -> writes on their way
const controls = new Map();  // id -> how to show it
const cards = new Map();     // channel -> its card
let changed = false;         // since the last save
let onAnswers = null;        // called when all values have come after a request
let fresh = new Set();
let answerTimer = null, retries = 0, monitorOn = false, calibrating = false;

const current = (id) => wanted.get(id) ?? device.get(id);

// --- Controls ---------------------------------------------------------------
function onOff(p, spec) { // a value may be the sum of several boxes, each worth `spec.box`
  const box = el('input', { id: `c${p.id}-${spec.box}`, type: 'checkbox' });
  const row = el('div', { className: 'control' },
    el('label', { htmlFor: box.id }, spec.label, el('code', { textContent: p.name })), box, el('p', { textContent: spec.hint }));
  row.dataset.param = `${p.channel}.${p.name}`;
  box.addEventListener('change', () => change(p.id, current(p.id) ^ spec.box));
  const others = controls.get(p.id);
  controls.set(p.id, (wire) => { box.checked = (wire & spec.box) !== 0; others?.(wire); });
  return row;
}

const noteName = (n) => ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][n % 12] + (Math.floor(n / 12) - 1);
function midiNumber(p, label) { // a note or the channel
  const number = el('input', { id: `c${p.id}`, type: 'number', min: p.min, max: p.max, step: 1 });
  const name = el('span', { className: 'note' });
  const row = el('div', { className: 'control' },
    el('label', { htmlFor: number.id }, label), el('span', { className: 'value' }, number, name));
  row.dataset.param = `${p.channel}.${p.name}`;
  number.addEventListener('change', () => {
    if (number.value === '' || !Number.isFinite(number.valueAsNumber)) return show(p.id);
    change(p.id, number.valueAsNumber);
  });
  controls.set(p.id, (wire) => {
    if (number.valueAsNumber !== wire) number.value = wire;
    name.textContent = p.name === 'note' ? noteName(wire) : '';
  });
  return row;
}

function control(p, spec) {
  if (spec.box) return onOff(p, spec);
  const list = stops(p, spec), key = `c${p.id}`;
  const label = el('label', { htmlFor: key }, spec.label, el('code', { textContent: p.name }));
  const number = el('input', { type: 'number', step: 'any', inputMode: 'decimal', ariaLabel: spec.label });
  const range = el('input', { id: key, type: 'range', min: 0, max: list.length - 1, step: 1 });
  const row = el('div', { className: 'control' }, label,
    el('span', { className: 'value' }, number, el('span', { className: 'unit', textContent: spec.unit ?? '' })),
    range, el('p', { textContent: spec.hint }));
  row.dataset.param = `${p.channel}.${p.name}`;
  range.addEventListener('input', () => change(p.id, list[range.value]));
  number.addEventListener('change', () => {
    if (number.value === '' || !Number.isFinite(number.valueAsNumber)) return show(p.id);
    change(p.id, spec.toWire(number.valueAsNumber));
  });
  controls.set(p.id, (wire) => {
    const text = spec.fromWire(wire);
    if (Number(number.value) !== text || number.value === '') number.value = text;
    range.value = nearest(list, wire);
    range.ariaValueText = `${text} ${spec.unit ?? ''}`.trim();
  });
  return row;
}

function change(id, asked) {
  const value = clamp(id, asked, current);
  if (value !== current(id)) {
    wanted.set(id, value);
    changed = true;
    link.write(id, paramMessage(id, value));
    watch();
  }
  show(id); // also when nothing changes: puts a slider moved too far back to its limit
  showPresets();
}

function show(id) {
  const value = current(id);
  if (value === undefined) return;
  controls.get(id)(value);
  const { channel } = paramById.get(id);
  if (channel[0] === 'P') {
    const from = place(current(paramId(channel, 'thr'))), to = place(current(paramId(channel, 'max')));
    Object.assign(cards.get(channel).range.style, { left: `${from}%`, width: `${to - from}%` });
  }
  if (channel[0] === 'H' && ['hit', 'rel', 'peak'].every((n) => current(paramId(channel, n)) !== undefined)) {
    const [from, letGo, to] = ['hit', 'rel', 'peak'].map((n) => depth(channel, current(paramId(channel, n))));
    Object.assign(cards.get(channel).range.style, { left: `${from}%`, width: `${Math.max(0, to - from)}%` });
    cards.get(channel).letGo.style.left = `${letGo}%`;
  }
}

function build() {
  const wide = matchMedia('(min-width: 861px)').matches;
  for (const [channel, name, where] of CARDS) {
    const params = PARAMS.filter((p) => p.channel === channel);
    const rows = (specs) => Object.entries(specs).map(([n, spec]) => control(params.find((p) => p.name === (spec.param ?? n)), spec));
    const piezo = channel[0] === 'P';
    const range = el('span', { className: 'range' });
    const strip = el('div', { className: 'strip', title: piezo ? 'Strength of the last hits' : 'How far it is pressed. Coloured: from "Press starts at" to "Plays at". Line: "Let go at"' }, range);
    const letGo = el('b'), level = el('i', { className: 'level', hidden: true });
    if (!piezo) strip.append(letGo, level);
    strip.setAttribute('aria-hidden', 'true');
    const card = el('section', { className: 'card' },
      el('h2', {}, el('span', {}, name, el('small', { textContent: where || 'foot' })), el('i', { className: 'led' })),
      strip, ...rows(channel === 'P2' ? PIEZO_MAIN : piezo ? HAT_MAIN : channel === 'H2' ? GASTANET_MAIN : HALL_MAIN));
    if (piezo) card.append(el('details', { open: wide }, el('summary', { textContent: 'Fine tuning' }), el('div', {}, ...rows(PIEZO_FINE))));
    card.dataset.channel = channel;
    $('cards').append(card);
    cards.set(channel, { card, strip, range, letGo, level, timer: null });
  }
  const p = (channel, name) => paramById.get(paramId(channel, name));
  $('notes').append(...CARDS.map(([c]) => midiNumber(p(c, 'note'), NAME[c])), midiNumber(p('MIDI', 'channel'), 'MIDI channel'));
  $('midi').open = wide;
  for (const list of Object.keys(LISTS)) presetBar(list);
}

// --- Presets ----------------------------------------------------------------
const store = (() => { try { return localStorage; } catch { return null; } })(); // null: the browser forbids it
const presets = new Presets(store);
const bars = {}; // list -> its selector
function presetBar(list) {
  const what = list === 'midi' ? 'MIDI preset' : 'Playing preset';
  const select = el('select', { id: `preset-${list}` });
  const button = (textContent, onclick) => el('button', { type: 'button', textContent, onclick, ariaLabel: `${textContent}: ${what}` });
  const kept = (f) => {
    try { f(); } catch { alert('This browser does not keep presets. Allow this page to store data, then try again.'); }
    fillPresets();
  };
  const newName = (text, suggested, now = '') => { // null: none, or not to be used
    const name = prompt(text, suggested)?.trim().slice(0, 60);
    if (!name || name === now) return null;
    if (READY[list].has(name)) { alert(`"${name}" is a ready-made preset. Choose another name.`); return null; }
    return !presets.isOwn(list, name) || confirm(`Replace the preset "${name}"?`) ? name : null;
  };
  const save = button('Save as', () => {
    const name = newName(`Name of the ${what}`, presets.isOwn(list, bars[list].last) ? bars[list].last : '');
    if (name) kept(() => { presets.save(list, name, take(list, current)); bars[list].last = name; });
  });
  const rename = button('Rename', () => {
    const old = chosen(list), own = presets.isOwn(list, old);
    const name = newName(own ? 'New name' : `"${old}" is ready-made and stays in the list. Name of your copy`, old, old);
    if (!name) return;
    kept(() => {
      if (own) presets.rename(list, old, name);
      else presets.save(list, name, presets.get(list, old));
      bars[list].last = name;
    });
  });
  const remove = button('Delete', () => {
    const name = chosen(list);
    if (confirm(`Delete the preset "${name}"?`)) kept(() => { presets.remove(list, name); bars[list].last = ''; });
  });
  select.onchange = () => {
    bars[list].last = select.value;
    apply(list, presets.get(list, select.value), current, change);
    showPresets();
  };
  bars[list] = { select, rename, remove, last: '' }; // `last`: chosen or saved last
  document.querySelector(`.presets[data-list=${list}]`).append(el('label', { htmlFor: select.id }, what), select, save, rename, remove);
  fillPresets();
}

// The preset the settings are, or were before they were changed; '' if none.
const chosen = (list) => {
  const { select, last } = bars[list];
  return select.value || (presets.get(list, last) ? last : '');
};

function fillPresets() {
  for (const [list, { select }] of Object.entries(bars)) {
    const group = (label, names) => (names.length
      ? [el('optgroup', { label }, ...names.map((n) => el('option', { value: n, textContent: n })))] : []);
    const own = presets.names(list), ready = [...READY[list].keys()];
    select.replaceChildren(el('option', { value: '', disabled: true }),
      ...group('Ready-made', ready), ...group('Yours', own));
  }
  showPresets();
}

// Shows the preset that the settings are, if any.
function showPresets() {
  if (device.size < PARAMS.length) return;
  for (const [list, { select, rename, remove, last }] of Object.entries(bars)) {
    const is = (name) => presets.get(list, name) && matches(list, presets.get(list, name), current);
    select.value = [last, ...presets.names(list), ...READY[list].keys()].find(is) ?? '';
    const name = chosen(list);
    select.options[0].textContent = name ? `${name}, changed` : select.options.length > 1 ? 'Choose a preset' : 'No presets yet';
    rename.disabled = !name;
    remove.disabled = !presets.isOwn(list, name);
  }
}

$('export').onclick = () => {
  const link = el('a', { href: URL.createObjectURL(new Blob([presets.text()], { type: 'application/json' })), download: 'orhaniq-presets.json' });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
};
$('import').onclick = () => $('import-file').click();
$('import-file').onchange = async (e) => {
  const [file] = e.target.files;
  if (!file) return;
  try {
    const count = presets.add(await file.text());
    $('files-state').textContent = count ? `${count} preset${count > 1 ? 's' : ''} added.` : 'You have all of these presets already.';
  } catch {
    $('files-state').textContent = `Nothing added: ${file.name} is not a file of cajon presets, or this browser does not keep presets.`;
  }
  e.target.value = ''; // so that the same file can be chosen again
  fillPresets();
};
addEventListener('storage', () => { presets.reload(); fillPresets(); }); // changed in another tab

// --- Hits -------------------------------------------------------------------
function flash(channel) {
  const c = cards.get(channel);
  c.card.classList.add('hit');
  clearTimeout(c.timer);
  c.timer = setTimeout(() => c.card.classList.remove('hit'), 90);
}

function hit({ channel, peak, velocity }) {
  if (channel[0] === 'P') { // the others show how far they are pressed
    const { strip } = cards.get(channel);
    const mark = el('i');
    mark.style.left = `${place(peak)}%`;
    strip.append(mark);
    const marks = strip.querySelectorAll('i');
    marks.forEach((m, i) => { m.style.opacity = 1 - (marks.length - 1 - i) / 12; });
    if (marks.length > 12) marks[0].remove();
  }
  const rows = $('hits');
  rows.prepend(el('tr', {}, el('td', { textContent: NAME[channel] }), el('td', { textContent: peak }), el('td', { textContent: velocity })));
  if (rows.children.length > 200) rows.lastChild.remove();
}

// How far the Qastanets and the Gastanet are pressed. The cajon sends it for 5 s after each request.
function showLevels(levels) {
  levels.forEach((v, i) => {
    const { level } = cards.get(`H${i}`);
    level.hidden = false;
    level.style.left = `${depth(`H${i}`, v)}%`;
  });
}
const askLevels = () => { if (link && !document.hidden && !calibrating) link.command(message(ID.hallLevels)); };

function setMonitor(on) {
  monitorOn = on;
  $('monitor').textContent = on ? 'Stop' : 'Show hits';
  document.querySelector('.scroll').hidden = !on && !$('hits').children.length;
  $('hits-hint').hidden = on;
  link?.command(message(ID.hitMonitor, on ? 1 : 0));
}

// --- Messages ---------------------------------------------------------------
function setStatus(text, on = false) {
  $('status').classList.toggle('on', on);
  if ($('status').lastChild.textContent !== text) $('status').lastChild.textContent = text;
}
let firmware = '';
function idle() {
  showPresets();
  setStatus(`Connected${firmware}${changed ? ' · not saved yet' : ''}`, true);
}

function watch() { // that the cajon answers
  clearTimeout(answerTimer);
  answerTimer = setTimeout(() => {
    if (calibrating) return;
    if (device.size < PARAMS.length && retries-- > 0) return readAll(); // it may still be starting
    wanted.clear();
    unanswered.clear();
    for (const id of device.keys()) show(id);
    setStatus('The cajon does not answer. Unplug it, plug it in again and wait a moment.');
  }, 1500);
}

function request(then = null) { // all values
  fresh = new Set();
  onAnswers = then;
  link.command(message(ID.requestAll));
  watch();
}

function receiveParam({ id, value }) {
  device.set(id, value);
  const writes = unanswered.get(id) ?? 0;
  if (writes) unanswered.set(id, writes - 1);
  else fresh.add(id); // not the answer to a write, so to the request for all
  // While newer values are on their way this answer is old news, and would make a slider jump.
  if (writes <= 1 && !link.waiting(id)) wanted.delete(id);
  if (device.size < PARAMS.length) return;
  $('editor').hidden = false;
  show(id);
  if (fresh.size === PARAMS.length) {
    fresh = new Set();
    for (const p of PARAMS) show(p.id);
    const then = onAnswers;
    onAnswers = null;
    clearTimeout(answerTimer);
    idle();
    return then?.();
  }
  if (wanted.size) watch();
  else if (!onAnswers) clearTimeout(answerTimer);
  idle();
}

function receive(bytes) {
  if ((bytes[0] & 0xf0) === 0x90 && bytes[2] > 0) { // instruments may share a note
    return CHANNELS.filter((c) => device.get(paramId(c, 'note')) === bytes[1]).forEach(flash);
  }
  const m = parse(bytes);
  if (m?.type === 'param') receiveParam(m);
  if (m?.type === 'hit') hit(m);
  if (m?.type === 'levels' && !$('editor').hidden) showLevels(m.levels);
  if (m?.type === 'info') {
    firmware = ` · firmware ${m.firmware}, protocol ${m.protocol}`;
    $('warning').hidden = m.protocol === PROTOCOL_VERSION;
    $('warning').textContent = `This cajon speaks protocol ${m.protocol}, and this page knows protocol ${PROTOCOL_VERSION}. `
      + 'Settings may not work as shown. Look for a newer version of this page.';
    calibrationOver?.();
  }
  if (m?.type === 'diagnostics') {
    $('diagnostics').hidden = !m.abnormal && m.count === 0 && !m.dump;
    $('diagnostics').firstElementChild.textContent = `Last restart: ${m.reason}. Unexpected restarts so far: ${m.count}.`
      + (m.dump ? ' A crash report is waiting on the cajon: put it in update mode and download the report from its update page.' : '');
  }
}

// --- Buttons ----------------------------------------------------------------
const loseChanges = () => !changed || confirm('This replaces the changes you have not saved. Continue?');

$('save').onclick = () => {
  link.command(message(ID.save));
  request(() => { // the cajon answers nothing to a save itself; it handles messages in order
    changed = wanted.size > 0;
    if (changed) idle();
    else setStatus('Saved. The cajon keeps these settings when unplugged.', true);
  });
};
function replaceAll(id, stays) {
  if (!loseChanges()) return;
  wanted.clear();
  fresh = new Set();
  for (const bar of Object.values(bars)) bar.last = '';
  onAnswers = () => { changed = stays; idle(); };
  link.command(message(id));
  watch();
}
$('load').onclick = () => replaceAll(ID.load, false);
$('reset').onclick = () => replaceAll(ID.resetDefaults, true);
$('monitor').onclick = () => setMonitor(!monitorOn);
$('clear').onclick = () => {
  link.command(message(ID.clearDiagnostics));
  link.command(message(ID.diagnostics));
};

// --- Calibration ------------------------------------------------------------
let calibrationOver = null, calibrationTimers = [];
const say = (text) => { $('calibration-state').textContent = text; };
function stopCalibration() {
  calibrationTimers.forEach(clearTimeout);
  calibrationTimers = [];
  calibrationOver = null;
  calibrating = false;
  $('calibration-start').disabled = false;
}
$('calibrate').onclick = () => {
  say('');
  $('calibration-close').textContent = 'Cancel';
  $('calibration-start').textContent = 'Start';
  $('calibration').showModal();
};
$('calibration-close').onclick = () => $('calibration').close();
$('calibration').addEventListener('cancel', (e) => { if (calibrating) e.preventDefault(); });
$('calibration-start').onclick = () => {
  calibrating = true;
  $('calibration-start').disabled = true;
  $('calibration-close').disabled = true;
  link.command(message(ID.calibrate));
  say('Get ready: the blue light comes on in a second.');
  const after = (ms, f) => calibrationTimers.push(setTimeout(f, ms));
  const end = (text) => {
    stopCalibration();
    $('calibration-close').disabled = false;
    $('calibration-close').textContent = 'Close';
    $('calibration-start').textContent = 'Calibrate again';
    say(text);
  };
  // It blinks for 1.2 s, then answers nothing until it is done.
  after(1300, () => say('Now: press each Qastanet and the Gastanet fully, one second each.'));
  after(2000, () => {
    calibrationOver = () => {
      end('Done. Fewer than three amber flashes? Then one was missed: calibrate again.');
      changed = false;
      if (link) request();
    };
    const ask = () => { link?.command(message(ID.deviceInfo)); after(400, ask); };
    ask();
  });
  after(16000, () => end('The cajon did not come back. Unplug it, plug it in again and try once more.'));
};

addEventListener('beforeunload', (e) => { if (changed && link) e.preventDefault(); });

// --- Connecting -------------------------------------------------------------
const introText = (text) => { $('intro-text').textContent = text; };

function disconnect() {
  if (!link) return;
  link.close();
  link = null;
  input.onmidimessage = null;
  input = output = null;
  clearTimeout(answerTimer);
  stopCalibration();
  $('calibration-close').disabled = false;
  $('calibration').close();
  device.clear(); wanted.clear(); unanswered.clear();
  firmware = '';
  for (const c of cards.values()) c.level.hidden = true;
  for (const id of ['editor', 'actions', 'warning', 'diagnostics']) $(id).hidden = true;
  $('intro').hidden = false;
}

function connect(newOutput, newInput) {
  disconnect();
  output = newOutput;
  input = newInput;
  link = new Link((bytes) => {
    if (paramById.has(bytes[2])) unanswered.set(bytes[2], (unanswered.get(bytes[2]) ?? 0) + 1);
    output.send(bytes);
  });
  input.onmidimessage = (e) => receive(Array.from(e.data));
  changed = false;
  for (const id of ['connect', 'intro', 'ports']) $(id).hidden = true;
  $('actions').hidden = false;
  setStatus('Reading the settings', true);
  retries = 3;
  readAll();
}

function readAll() {
  link.command(message(ID.deviceInfo));
  request();
  link.command(message(ID.diagnostics));
  setMonitor(monitorOn);
}

function findCajon() {
  const inputs = connectedPorts(access.inputs), outputs = connectedPorts(access.outputs);
  if (link) {
    if (outputs.some((o) => o.id === output.id)) return;
    disconnect();
  }
  const out = outputs.find(isCajon), inp = inputs.find(isCajon);
  if (out && inp) return connect(out, inp);
  setStatus('Not connected');
  const select = $('ports').querySelector('select');
  $('ports').hidden = outputs.length === 0;
  introText(outputs.length
    ? 'No MIDI device is called OrhaniQ. Plug the cajon in, or choose it from the list.'
    : 'Plug the cajon into this device with a USB cable that carries data. It connects by itself.');
  select.replaceChildren(el('option', { value: '', textContent: 'Choose a MIDI device' }),
    ...outputs.map((o) => el('option', { value: o.id, textContent: o.name })));
  select.onchange = () => {
    const chosen = outputs.find((o) => o.id === select.value);
    const back = chosen && inputs.find((i) => i.name === chosen.name);
    if (back) connect(chosen, back);
    else if (chosen) introText(`${chosen.name} only receives, so it cannot be the cajon. Choose another one.`);
  };
}

async function start() {
  try {
    access = await navigator.requestMIDIAccess({ sysex: true });
  } catch {
    $('connect').hidden = false;
    introText('The browser did not allow MIDI. Press Connect again and choose Allow. If it does not ask any more, '
      + 'allow MIDI for this page in the browser\'s site settings.');
    return;
  }
  $('connect').hidden = true;
  access.onstatechange = findCajon;
  findCajon();
}

navigator.serviceWorker?.register('sw.js').catch(() => {}); // without it the page only needs internet each time
build();
setInterval(askLevels, 1000);
$('connect').onclick = start;
setStatus('Not connected');
if (!navigator.requestMIDIAccess) {
  introText(/iPhone|iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
    ? 'Safari cannot change the cajon\'s settings. Install the app Web MIDI Browser from the App Store and open this address there.'
    : 'This browser cannot talk to MIDI devices. Open this page in Chrome or Edge on a computer, or in Chrome on an Android phone.');
} else {
  introText('Plug the cajon into this device by USB, then press Connect and allow MIDI. You can keep playing while you change the settings.');
  $('connect').hidden = false;
  const allowed = await navigator.permissions?.query({ name: 'midi', sysex: true }).catch(() => null);
  if (allowed?.state === 'granted') start();
}
