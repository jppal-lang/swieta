import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectPacket, publishPacket, subscribePacket, splitPackets, parsePublish, MqttClient } from '../../assets/js/net/mqtt.js';
import { makeRoomCode, parseRoomCode, extractRoomCode, seal, open, b64u, unb64u, RelayLink } from '../../assets/js/net/relay.js';
import { startBroker } from '../../scripts/test-broker.mjs';

test('pakiety MQTT: publish da się rozłożyć z powrotem, także w kawałkach', () => {
  const payload = new Uint8Array(300).map((_, i) => i & 255);
  const pkt = publishPacket('a/b', payload);
  const [pk, rest] = splitPackets(pkt.slice(0, 100));
  assert.equal(pk.length, 0);
  assert.equal(rest.length, 100);
  const [pk2] = splitPackets(pkt);
  assert.equal(pk2.length, 1);
  const { topic, payload: p } = parsePublish(pk2[0]);
  assert.equal(topic, 'a/b');
  assert.deepEqual([...p], [...payload]);
  assert.equal(connectPacket('x')[0], 0x10);
  assert.equal(subscribePacket(1, 't')[0], 0x82);
});

test('kod pokoju: format, link i odrzucanie śmieci', () => {
  const c = makeRoomCode(1);
  const p = parseRoomCode(c);
  assert.equal(p.broker, 1);
  assert.equal(p.key.length, 16);
  assert.equal(extractRoomCode(`https://prografit.pl/swieta/admin/#r=${c}`), c);
  assert.equal(extractRoomCode('https://x/admin/#p=abc'), null);
  assert.equal(parseRoomCode('0.abc.def'), null);
  assert.deepEqual([...unb64u(b64u(Uint8Array.from([0, 255, 7])))], [0, 255, 7]);
});

test('szyfrowanie: odszyfruje tylko właściwy klucz', async () => {
  const k1 = await crypto.subtle.importKey('raw', crypto.getRandomValues(new Uint8Array(16)), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const k2 = await crypto.subtle.importKey('raw', crypto.getRandomValues(new Uint8Array(16)), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const box = await seal(k1, { t: 'update', name: 'Zosia' });
  assert.ok(!new TextDecoder().decode(box).includes('Zosia'));
  assert.deepEqual(await open(k1, box), { t: 'update', name: 'Zosia' });
  await assert.rejects(open(k2, box));
});

test('RelayLink: TV i telefon wymieniają wiadomości przez lokalny broker', { timeout: 20000 }, async () => {
  if (typeof WebSocket === 'undefined') return; // Node < 22
  const broker = await startBroker(18883);
  globalThis.localStorage = { getItem: () => null };
  try {
    const code = makeRoomCode(0);
    const urlFor = (l) => { l.url = broker.url; return l; };
    const tv = urlFor(new RelayLink('tv', code));
    const ph = urlFor(new RelayLink('admin', code));
    // obcy w tym samym pokoju, ale z innym kluczem – nic nie odczyta
    const stranger = urlFor(new RelayLink('admin', code.replace(/\.[^.]+$/, '.' + b64u(new Uint8Array(16)))));
    const got = [];
    tv.on('message', (m) => got.push(m));
    const opened = new Promise((r) => tv.on('open', r));
    assert.equal(await tv.start(), true);
    assert.equal(await stranger.start(), true);
    await stranger._raw({ t: 'update', evil: true });
    assert.equal(await ph.start(), true);
    await opened;
    await new Promise((r) => { if (ph.open) r(); else ph.on('open', r); });
    ph.send({ t: 'update', n: 1 });
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(got, [{ t: 'update', n: 1 }]);
    tv.close(); ph.close(); stranger.close();
  } finally {
    await broker.close();
  }
});

test('MqttClient zgłasza błąd, gdy broker nie odpowiada', { timeout: 15000 }, async () => {
  if (typeof WebSocket === 'undefined') return;
  const c = new MqttClient('ws://localhost:1/mqtt', { timeoutMs: 2000 });
  await assert.rejects(c.connect());
});
