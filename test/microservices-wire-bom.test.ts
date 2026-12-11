/**
 * A message that starts with a byte order mark, sent to a server on the 'nest' wire by
 * another system: each transport reads it as it always has (the codec work must not change
 * what the 'nest' wire receives).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { connect as natsConnect } from '@nats-io/transport-node';
import amqp from 'amqplib';
import mqtt from 'mqtt';
import { encodeFrame } from 'bunavel/microservices';
import {
  closeOpened,
  events,
  MQTT_URL,
  NATS_URL,
  P,
  REDIS_URL,
  RMQ_URL,
  start,
  transportOptions,
  type Name,
} from './fixtures/codec-fixtures';

afterEach(closeOpened);

const BOM = '﻿';
const body = () => `${BOM}${JSON.stringify({ pattern: P('seen'), data: 7 })}`;

/** Sends the message the way another system would, over `name`. */
const send: Record<Name, (port: number) => Promise<void>> = {
  TCP: async (port) => {
    const socket = await Bun.connect({ hostname: '127.0.0.1', port, socket: { data() {} } });

    // The mark first on the connection, then a frame.
    socket.write(`${BOM}${encodeFrame({ pattern: P('seen'), data: 7 })}`);
    await Bun.sleep(200);
    socket.end();
  },
  REDIS: async () => {
    const client = new RedisClient(REDIS_URL);

    await client.publish(P('seen'), body());
    client.close();
  },
  NATS: async () => {
    const nc = await natsConnect({ servers: NATS_URL });

    nc.publish(P('seen'), new TextEncoder().encode(body()));
    await nc.flush();
    await nc.close();
  },
  RMQ: async () => {
    const connection = await amqp.connect(RMQ_URL!);
    const channel = await connection.createChannel();

    channel.sendToQueue(transportOptions('RMQ', 0).queue as string, Buffer.from(body()));
    await channel.close();
    await connection.close();
  },
  MQTT: async () => {
    const client = await mqtt.connectAsync(MQTT_URL!);

    await client.publishAsync(P('seen'), Buffer.from(body()));
    await client.endAsync();
  },
};

/** What the server's event handler gets: TCP and NATS drop the mark; MQTT can't parse the
 * JSON and hands the whole text over as the data; Redis and RabbitMQ drop the message. */
const expected: Record<Name, unknown[]> = {
  TCP: [7],
  REDIS: [],
  NATS: [7],
  RMQ: [],
  MQTT: [body()],
};

const enabled: Record<Name, boolean> = {
  TCP: true,
  REDIS: Boolean(REDIS_URL),
  NATS: Boolean(NATS_URL),
  RMQ: Boolean(RMQ_URL),
  MQTT: Boolean(MQTT_URL),
};

describe("a byte order mark on the 'nest' wire", () => {
  for (const name of Object.keys(send) as Name[])
    test.skipIf(!enabled[name])(name, async () => {
      const app = await start(name, { wire: 'nest' });

      events.length = 0;
      await send[name](app.port ?? 0);
      await Bun.sleep(300);
      expect(events).toEqual(expected[name]);
    });
});
