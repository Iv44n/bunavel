/**
 * Run as a script (uncaught errors would fail a test): a publish callback and a `connect`
 * listener that throw, while the broker answers with a PUBACK and two messages in one chunk.
 * Prints what the client still did, as JSON.
 */
import { BunavelMqttClient } from '../../packages/microservices/src/transports/mqtt/client/bunavel-mqtt-client';
import { mqttPacket } from './mqtt-codec-helpers';
import { scriptedBroker } from './mqtt-scripted-broker';

const uncaught: string[] = [];

process.on('uncaughtException', (error) => uncaught.push(error.message));
const broker = scriptedBroker(4);

broker.onPacket = (conn, p) => {
  if (p.cmd !== 'publish') return;

  const gen = (packet: Record<string, unknown>) =>
    mqttPacket.generate(packet, { protocolVersion: 4 });
  const message = (n: number) => gen({ cmd: 'publish', topic: 'in', payload: `m${n}`, qos: 0 });

  conn.raw(Buffer.concat([gen({ cmd: 'puback', messageId: p.messageId }), message(1), message(2)]));
};

const c = new BunavelMqttClient(broker.url, { protocolVersion: 4, reconnectPeriod: 0 });
const messages: string[] = [];

c.on('message', (_t, payload) => messages.push(String(payload)));
c.on('connect', () => {
  throw new Error('a connect listener threw');
});

while (!c.connected) await Bun.sleep(5);

c.publish('out', 'x', { qos: 1 }, () => {
  throw new Error('a publish callback threw');
});
const end = Date.now() + 2000;

while (messages.length < 2 && Date.now() < end) await Bun.sleep(5);

const connected = c.connected;

await c.endAsync(true);
broker.stop();
console.log(JSON.stringify({ messages, connected, uncaught }));
