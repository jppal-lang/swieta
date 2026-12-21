// Lokalny broker MQTT przez WebSocket – tylko do testów (zastępuje publiczny przekaźnik).
// Uruchom: node scripts/test-broker.mjs [port]  (domyślnie 8883) albo importuj startBroker().
import { WebSocketServer, createWebSocketStream } from 'ws';
import aedesPkg from 'aedes';

export async function startBroker(port = 8883) {
  const aedes = typeof aedesPkg.createBroker === 'function' ? await aedesPkg.createBroker() : aedesPkg();
  const wss = new WebSocketServer({ port, handleProtocols: (protocols) => (protocols.has('mqtt') ? 'mqtt' : false) });
  wss.on('connection', (ws) => aedes.handle(createWebSocketStream(ws)));
  await new Promise((r) => wss.on('listening', r));
  return {
    url: `ws://localhost:${port}/mqtt`,
    aedes,
    close: () => new Promise((r) => { for (const c of wss.clients) c.terminate(); wss.close(() => aedes.close(r)); }),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const b = await startBroker(Number(process.argv[2]) || 8883);
  console.log('Broker testowy:', b.url);
}
