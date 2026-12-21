import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeSdp, decodeCode, buildSdp, parseSdp } from '../../assets/js/net/sdpcodec.js';

const SDP = `v=0\r
o=- 1082881571628280940 2 IN IP4 127.0.0.1\r
s=-\r
t=0 0\r
a=group:BUNDLE 0\r
m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r
c=IN IP4 0.0.0.0\r
a=candidate:1463603029 1 udp 2113937151 eba8f8c5-e960-4c3c-9a24-a9d4b6fbbb4a.local 42043 typ host generation 0 network-cost 999\r
a=candidate:2 1 udp 1686052607 83.12.200.7 51000 typ srflx raddr 0.0.0.0 rport 0\r
a=candidate:3 1 udp 2122129151 2a02:a311:1:2::5 50001 typ host\r
a=candidate:4 1 tcp 1518280447 192.168.1.10 9 typ host tcptype active\r
a=ice-ufrag:6EqS\r
a=ice-pwd:2Gsyi0zmC2f2z/i7xDBgRCyG\r
a=fingerprint:sha-256 46:2C:3E:FF:AF:E8:5E:06:D2:DD:7D:56:F5:6B:F2:CB:2A:EB:E7:16:B1:53:18:87:52:69:10:C0:39:28:B7:73\r
a=setup:actpass\r
a=mid:0\r
a=sctp-port:5000\r
`;

test('kod jest krótki i odtwarza wszystkie istotne pola', () => {
  const code = encodeSdp(SDP, { kind: 'offer', pairId: 4000000123 });
  assert.ok(code.length < 200, 'długość kodu: ' + code.length);
  assert.match(code, /^[A-Za-z0-9_-]+$/);
  const d = decodeCode(code);
  assert.equal(d.kind, 'offer');
  assert.equal(d.pairId, 4000000123);
  assert.equal(d.ufrag, '6EqS');
  assert.equal(d.pwd, '2Gsyi0zmC2f2z/i7xDBgRCyG');
  assert.equal(d.setup, 'actpass');
  assert.equal(d.fingerprint, '46:2C:3E:FF:AF:E8:5E:06:D2:DD:7D:56:F5:6B:F2:CB:2A:EB:E7:16:B1:53:18:87:52:69:10:C0:39:28:B7:73');
  assert.deepEqual(d.candidates.map((c) => `${c.type} ${c.addr} ${c.port}`), [
    'host eba8f8c5-e960-4c3c-9a24-a9d4b6fbbb4a.local 42043',
    'srflx 83.12.200.7 51000',
    'host 2a02:a311:1:2:0:0:0:5 50001',
  ], 'kandydaci TCP są pomijani');
});

test('odtworzone SDP da się ponownie sparsować', () => {
  const d = decodeCode(encodeSdp(SDP, { kind: 'answer', pairId: 1 }));
  const again = parseSdp(buildSdp(d));
  assert.equal(again.ufrag, d.ufrag);
  assert.equal(again.candidates.length, 3);
});

test('uszkodzony kod daje czytelny błąd', () => {
  const code = encodeSdp(SDP, { kind: 'offer', pairId: 1 });
  assert.throws(() => decodeCode(code.slice(0, 20)), /ucięty/);
  assert.throws(() => decodeCode('!!!'), /kod/i);
});
