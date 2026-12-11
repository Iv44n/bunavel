/**
 * The MQTT native envelope as it goes on the wire (TEST_MQTT_URL): the marker `bv` holds a
 * request's reply topic on either client and version; with another codec over MQTT 5 the
 * Response Topic does too; replies go unmarked; a `replyTo` key is not a
 * reply topic.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import mqtt from 'mqtt';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  MessagePattern,
  type ClientOptions,
  type MicroserviceOptions,
} from 'bunavel/microservices';
import { closeOpened, MQTT_URL, ns, opened, P, start, tilde } from './fixtures/codec-fixtures';
import { until } from './fixtures/microservices-helpers';

afterEach(closeOpened);

interface Seen {
  topic: string;
  value: Record<string, unknown>;
  responseTopic?: unknown;
}

/** A plain `mqtt` client recording what arrives on `filter`, decoded (tilde's `~` taken off). */
async function spy(filter: string, protocolVersion: 4 | 5 = 5) {
  const raw = await mqtt.connectAsync(MQTT_URL!, { protocolVersion });

  opened.push({ close: () => raw.endAsync() });
  const seen: Seen[] = [];

  raw.on('message', (topic, payload, packet) =>
    seen.push({
      topic,
      value: JSON.parse(payload.toString().replace(/^~/, '')),
      responseTopic: packet.properties?.responseTopic,
    }),
  );
  await raw.subscribeAsync(filter);

  return { raw, seen };
}

function client(protocolVersion: 4 | 5, kind: 'bunavel' | 'mqtt.js', codec?: typeof tilde) {
  const proxy = createClient({
    transport: 'MQTT',
    wire: 'native',
    codec,
    options: { url: MQTT_URL, protocolVersion, client: kind },
    timeout: 3000,
  } as ClientOptions);

  opened.push(proxy);

  return proxy;
}

const REPLY = /^b\/r\/[A-Za-z0-9_-]{8}$/;

describe.skipIf(!MQTT_URL)('the MQTT native envelope', () => {
  for (const kind of ['bunavel', 'mqtt.js'] as const)
    for (const protocolVersion of [4, 5] as const)
      test(`a request names its reply topic once (${kind}, MQTT ${protocolVersion === 5 ? '5' : '3.1.1'})`, async () => {
        await start('MQTT', { wire: 'native', options: { url: MQTT_URL, protocolVersion } });
        const requests = await spy(P('echo'), protocolVersion);
        const replies = await spy('b/r/#', protocolVersion);

        expect(await client(protocolVersion, kind).send(P('echo'), 7)).toEqual({ echoed: 7 });
        await until(() => requests.seen.length === 1 && replies.seen.length === 1, 3000);
        const [request] = requests.seen;
        const [reply] = replies.seen;

        expect(reply!.topic).toMatch(REPLY);
        // With JSON the marker holds it, and no MQTT 5 property goes.
        expect(request!.value.bv).toBe(reply!.topic);
        expect(request!.responseTopic).toBeUndefined();
        expect(Object.keys(request!.value).sort()).toEqual(['bv', 'data', 'id', 'pattern']);
        // The reply goes unmarked.
        expect(reply!.value).toEqual({
          id: request!.value.id,
          response: { echoed: 7 },
          isDisposed: true,
        });
      });

  for (const kind of ['bunavel', 'mqtt.js'] as const)
    test(`with another codec over MQTT 5 the Response Topic names it too (${kind})`, async () => {
      const options = { url: MQTT_URL, protocolVersion: 5 };

      await start('MQTT', { wire: 'native', codec: tilde, options });
      const requests = await spy(P('echo'));
      const replies = await spy('b/r/#');

      expect(await client(5, kind, tilde).send(P('echo'), 3)).toEqual({ echoed: 3 });
      await until(() => requests.seen.length === 1 && replies.seen.length === 1, 3000);
      const [request] = requests.seen;

      // Both: a broker drops the Response Topic for a server subscribed over 3.1.1.
      expect(request!.value.bv).toBe(replies.seen[0]!.topic);
      expect(request!.responseTopic).toBe(replies.seen[0]!.topic);
      expect(replies.seen[0]!.value).toEqual({
        id: request!.value.id,
        response: { echoed: 3 },
        isDisposed: true,
      });
    });

  for (const kind of ['bunavel', 'mqtt.js'] as const)
    test(`another codec over MQTT 5, to a server on 3.1.1, is answered (${kind})`, async () => {
      const options = { url: MQTT_URL, protocolVersion: 4 };

      await start('MQTT', { wire: 'native', codec: tilde, options });
      expect(await client(5, kind, tilde).send(P('echo'), 4)).toEqual({ echoed: 4 });
    });

  test('a request with only the marker (no reply topic) gets no reply', async () => {
    const app = await start('MQTT', { wire: 'native' });
    const raw = await mqtt.connectAsync(MQTT_URL!);

    opened.push({ close: () => raw.endAsync() });
    const envelope = { pattern: P('echo'), data: 2, id: 'x', bv: 1, replyTo: 'b/r/abcdefgh' };

    await raw.publishAsync(P('echo'), JSON.stringify(envelope));
    await until(() => app.logs.warnings.some((w) => w.includes('"b/r/"')), 3000);
  });

  test("a Response Topic that isn't a client's is refused like one in the envelope", async () => {
    const app = await start('MQTT', {
      wire: 'native',
      options: { url: MQTT_URL, protocolVersion: 5 },
    });
    const evil = await spy('evil/#');
    const raw = await mqtt.connectAsync(MQTT_URL!, { protocolVersion: 5 });

    opened.push({ close: () => raw.endAsync() });
    const envelope = { pattern: P('echo'), data: 1, id: '1', bv: 1 };

    await raw.publishAsync(P('echo'), JSON.stringify(envelope), {
      properties: { responseTopic: 'evil/topic' },
    });
    await until(() => app.logs.warnings.some((w) => w.includes('reply topic')), 3000);
    await Bun.sleep(100);
    expect(evil.seen).toEqual([]);
  });

  test('a # filter over the reply topics does not take the unmarked replies for events', async () => {
    const seen: unknown[] = [];

    @Controller()
    class All {
      @MessagePattern(`${ns}/#`)
      all(data: unknown) {
        seen.push(data);

        return 'ok';
      }
    }
    @Module({ controllers: [All] })
    class AllModule {}
    const options = { url: MQTT_URL, replyPrefix: ns };
    const app = await Bunavel.createMicroservice(AllModule, {
      transport: 'MQTT',
      wire: 'native',
      options,
    } as MicroserviceOptions);

    opened.push(app);
    await app.listen();
    const proxy = createClient({ transport: 'MQTT', wire: 'native', options, timeout: 3000 });

    opened.push(proxy);
    // Its reply comes on `${ns}/r/<id>`, which `${ns}/#` matches too.
    expect(await proxy.send(`${ns}/job`, 1)).toBe('ok');
    await Bun.sleep(150);
    expect(seen).toEqual([1]);
  });
});
