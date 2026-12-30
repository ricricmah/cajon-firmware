// The way from the first firmware (v1.0) to this one. That firmware takes the command over Bluetooth only and ignores it over USB.
import { connectedPorts } from '../shared/ports.js';
import { message } from '../shared/sysex.js';

const $ = (id) => document.getElementById(id);
const say = (text) => { $('status').textContent = text; };
let access, output, sent;

function find() {
  if (sent) return; // the cajon has closed Bluetooth: that is right
  output = connectedPorts(access.outputs).find((p) => /cajon ble/i.test(p.name ?? ''));
  $('update-mode').disabled = !output;
  say(output ? `Found: ${output.name}` : 'Not found. Connect CAJON BLE MIDI as in step 3; this page then finds it by itself.');
}

$('connect').onclick = async () => {
  try {
    access = await navigator.requestMIDIAccess({ sysex: true });
  } catch {
    return say('Chrome did not allow MIDI. Click the symbol left of the address, allow MIDI devices and reload the page.');
  }
  $('connect').hidden = true;
  access.onstatechange = find;
  find();
};
$('update-mode').onclick = () => {
  sent = true;
  $('update-mode').disabled = true;
  output.send(message(0x54, 0x55, 0x7F));
  say('Sent. The Bluetooth connection ends now, that is right. Go on with step 5. No CAJON-Updater after a minute? Reload this page and start at step 3.');
};
$('no-midi').hidden = Boolean(navigator.requestMIDIAccess);
$('connect').hidden = !navigator.requestMIDIAccess;
