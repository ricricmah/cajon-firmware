// Sends to the cajon no faster than it may be sent to (FR-ED-03): at most 48 messages a second.
// Of a control being dragged only the newest value goes out; commands wait until all values have.
const SPACING_MS = 21;

export class Link {
  #send; #writes = new Map(); #commands = []; #last = -Infinity; #timer = null;
  constructor(send) { this.#send = send; }

  write(id, message) {
    this.#writes.delete(id); // to the end: `max` moved first must arrive first
    this.#writes.set(id, message);
    this.#pump();
  }
  command(message) { this.#commands.push(message); this.#pump(); }
  waiting(id) { return this.#writes.has(id); }
  close() { clearTimeout(this.#timer); this.#timer = null; this.#send = () => {}; this.#writes.clear(); this.#commands = []; }

  #pump() {
    if (this.#timer !== null) return;
    const wait = this.#last + SPACING_MS - performance.now();
    if (wait > 0) {
      this.#timer = setTimeout(() => { this.#timer = null; this.#pump(); }, wait);
      return;
    }
    let next;
    if (this.#writes.size) {
      const [id, message] = this.#writes.entries().next().value;
      this.#writes.delete(id);
      next = message;
    } else next = this.#commands.shift();
    if (!next) return;
    this.#last = performance.now();
    this.#send(next);
    if (this.#writes.size || this.#commands.length) this.#pump();
  }
}
