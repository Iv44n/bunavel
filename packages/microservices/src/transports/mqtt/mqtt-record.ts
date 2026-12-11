import type { Codec } from '../../interfaces/codec.interface';
import { toBuffer } from '../../wire/codec-io';
import { jsonCodec } from '../../wire/json-codec';
import type {
  MqttPublishOptions,
  MqttPublishProperties,
  MqttQoS,
} from '../../interfaces/mqtt-options.interface';

/**
 * An MQTT payload with publish options: its QoS, retain flag and MQTT 5 properties (user
 * properties among them). Send one as the data of `send()` or `emit()`, or return one from a
 * handler: its `data` goes in the packet, and its options on the PUBLISH.
 */
export class MqttRecord<TData = unknown> {
  constructor(
    readonly data: TData,
    readonly options?: MqttPublishOptions,
  ) {}
}

/**
 * Builds an MqttRecord:
 *
 *   new MqttRecordBuilder(order).setQoS(1).setProperties({ userProperties: { tenant: 'acme' } }).build()
 */
export class MqttRecordBuilder<TData = unknown> {
  private options: MqttPublishOptions | undefined;

  constructor(private data?: TData) {}

  setData(data: TData): this {
    this.data = data;

    return this;
  }

  setQoS(qos: MqttQoS): this {
    this.options = { ...this.options, qos };

    return this;
  }

  setRetain(retain: boolean): this {
    this.options = { ...this.options, retain };

    return this;
  }

  setDup(dup: boolean): this {
    this.options = { ...this.options, dup };

    return this;
  }

  /** MQTT 5 properties: `userProperties`, `contentType`, `messageExpiryInterval`... */
  setProperties(properties: MqttPublishProperties): this {
    this.options = { ...this.options, properties };

    return this;
  }

  build(): MqttRecord<TData> {
    return new MqttRecord(this.data as TData, this.options);
  }
}

/**
 * The packet encoded with `codec`, and its publish options: an MqttRecord's data goes in the
 * packet (as `data`, or `response` for a reply) and its options on the message.
 * `userProperties` (a client's) fill in what the record's own don't set.
 */
export function encodeRecord(
  packet: Record<string, unknown>,
  key: 'data' | 'response',
  userProperties?: Record<string, string | string[]>,
  codec: Codec = jsonCodec,
): { body: string | Buffer; options: MqttPublishOptions } {
  const value = packet[key];
  const record = value instanceof MqttRecord ? value : undefined;
  const encoded = codec.encode(record ? { ...packet, [key]: record.data } : packet);
  // Bytes are copied: mqtt queues a message published while disconnected.
  const body = typeof encoded === 'string' ? encoded : toBuffer(encoded);
  const options: MqttPublishOptions = { ...record?.options };

  // Only when there are some: a broker drops a message whose user properties are an empty object.
  if (userProperties && Object.keys(userProperties).length > 0)
    options.properties = {
      ...options.properties,
      userProperties: { ...userProperties, ...options.properties?.userProperties },
    };

  return { body, options };
}
