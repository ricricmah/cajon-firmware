// The cajon among the MIDI devices of a browser.
// Not [...map.values()]: the app Web MIDI Browser (iPhone) brings its own Web MIDI, whose lists only know forEach.
export function connectedPorts(map) {
  const list = [];
  map.forEach((port) => { if (port.state !== 'disconnected') list.push(port); });
  return list;
}
export const isCajon = (port) => /orhaniq|cajon/i.test(port.name ?? ''); // firmware before 2026-12-28 is called CAJON MIDI
