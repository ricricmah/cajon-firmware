// Presets (FSD §22.2, FR-ED-12..15): named values, kept in this browser. No page needed: also tested in Node.
import { clamp, paramById, PARAMS } from '../shared/sysex.js';

const KEY = 'cajon-presets'; // the old name stays, here and in the file: another one would lose what players have saved
const isMidi = (p) => p.name === 'note' || p.name === 'channel';
const key = (p) => `${p.channel}.${p.name}`; // as in the file: "P0.thr", in the cajon's own numbers
// Which parameters each list holds. `peak` is in none: the calibration sets it, for this unit alone.
export const LISTS = { playing: PARAMS.filter((p) => !isMidi(p) && p.name !== 'peak'), midi: PARAMS.filter(isMidi) };

const midi = (H0, H1, H2, P0, P1, P2, channel) => ({
  'H0.note': H0, 'H1.note': H1, 'H2.note': H2, 'P0.note': P0, 'P1.note': P1, 'P2.note': P2, 'MIDI.channel': channel,
});
export const READY = {
  playing: new Map(),
  midi: new Map([
    ['Standard', midi(62, 65, 69, 60, 64, 67, 1)],
    ['General MIDI', midi(61, 60, 39, 42, 42, 36, 10)], // bongos, hand clap, closed hi-hat, bass drum
  ]),
};

// The values of a list right now: `current(id)`.
export const take = (list, current) => Object.fromEntries(LISTS[list].map((p) => [key(p), current(p.id)]));
const entries = (list, values) => LISTS[list].filter((p) => key(p) in values).map((p) => [p.id, values[key(p)]]);
export const matches = (list, values, current) => entries(list, values).every(([id, v]) => current(id) === v);

// Changes to the values of a preset. A value may have to wait for its partner, such as `rel` for `hit`.
export function apply(list, values, current, change) {
  let left = entries(list, values);
  for (let pass = 0; pass < 2; pass++) {
    left = left.filter(([id, v]) => {
      if (clamp(id, v, current) !== v) return true;
      change(id, v);
      return false;
    });
  }
}

// Only what is a preset of this list; null if nothing is left.
function checked(list, values) {
  if (typeof values !== 'object' || values === null) return null;
  const good = entries(list, values).filter(([id, v]) => Number.isInteger(v) && v >= paramById.get(id).min && v <= paramById.get(id).max);
  return good.length ? Object.fromEntries(good.map(([id, v]) => [key(paramById.get(id)), v])) : null;
}

const toText = (own) => JSON.stringify({ 'cajon-presets': 1, playing: [...own.playing], midi: [...own.midi] }, null, 1);
// { playing: Map, midi: Map } from a file or the browser's store; an error if it holds no presets.
export function fromText(text) {
  const data = JSON.parse(text);
  if (data?.['cajon-presets'] !== 1) throw new Error('not a preset file');
  const read = (list) => new Map((Array.isArray(data[list]) ? data[list] : [])
    .filter((e) => Array.isArray(e) && typeof e[0] === 'string' && e[0].trim())
    .map(([name, values]) => [name.trim().slice(0, 60), checked(list, values)]).filter(([, values]) => values));
  return { playing: read('playing'), midi: read('midi') };
}

export class Presets {
  #store; #own;
  constructor(store) { this.#store = store; this.reload(); }
  reload() {
    try { this.#own = fromText(this.#store.getItem(KEY)); } catch { this.#own = { playing: new Map(), midi: new Map() }; }
  }
  names(list) { return [...this.#own[list].keys()].sort((a, b) => a.localeCompare(b)); }
  isOwn(list, name) { return this.#own[list].has(name); }
  get(list, name) { return this.#own[list].get(name) ?? READY[list].get(name); }
  text() { return toText(this.#own); }

  // These throw if the browser does not keep them; then nothing changed.
  #edit(f) {
    this.reload(); // another tab may have changed them
    f(this.#own);
    try { this.#store.setItem(KEY, this.text()); } catch (e) { this.reload(); throw e; }
  }
  save(list, name, values) { this.#edit((own) => own[list].set(name, values)); }
  remove(list, name) { this.#edit((own) => own[list].delete(name)); }
  rename(list, from, to) {
    this.#edit((own) => { const values = own[list].get(from); own[list].delete(from); own[list].set(to, values); });
  }
  // Adds those of a file, replacing none: a different one of the same name gets a number. Returns how many.
  add(text) {
    const more = fromText(text);
    let count = 0;
    this.#edit((own) => {
      for (const list of Object.keys(LISTS)) {
        for (const [name, values] of more[list]) {
          const same = (n) => JSON.stringify(checked(list, this.get(list, n))) === JSON.stringify(values);
          let free = name;
          for (let i = 2; this.get(list, free) && !same(free); i++) free = `${name} (${i})`;
          if (this.get(list, free)) continue;
          own[list].set(free, values);
          count++;
        }
      }
    });
    return count;
  }
}
