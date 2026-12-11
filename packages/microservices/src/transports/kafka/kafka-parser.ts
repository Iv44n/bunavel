import type { KafkaParserConfig } from '../../interfaces/kafka-options.interface';
import { codecLabel, decodeBytes } from '../../wire/codec-io';
import { jsonCodec } from '../../wire/json-codec';
import type { ResolvedWire } from '../../wire/resolve-wire';
import type { Readable } from '../../wire/wire-marker';
import { isBytesRecord, kafkaReading } from './kafka-marker';
import { KAFKA_DEFAULT_MAX_MESSAGE_SIZE, KafkaHeaders } from './kafka.constants';
import type { PlatformaticMessage } from './kafka-package';

/** A header's value as received: a repeated header's values are collected in an array. */
export type RawHeaderValue = Buffer | null | Array<Buffer | null>;

/**
 * A received record as handlers get it (`KafkaContext.getMessage()`): the
 * message shape, with the key, value and headers decoded by the parser.
 */
export interface KafkaMessage {
  key: unknown;
  value: unknown;
  headers: Record<string, unknown>;
  /** Strings. */
  offset: string;
  timestamp: string;
  topic: string;
  partition: number;
  size: number;
}

// The headers replies are routed with are text, whatever the sender put in them.
const TRANSPORT_HEADERS = new Set<string>([
  KafkaHeaders.CORRELATION_ID,
  KafkaHeaders.REPLY_TOPIC,
  KafkaHeaders.REPLY_PARTITION,
]);

/** Thrown for a record larger than `maxMessageSize`. */
export class KafkaMessageTooLargeError extends Error {
  constructor(length: number) {
    super(`The packet length (${length}) exceeds the maximum allowed length`);
    this.name = 'MaxPacketLengthExceededException';
  }
}

/** A platformatic record's headers as an object, repeated keys as arrays. */
export function rawHeaders(message: PlatformaticMessage): Record<string, RawHeaderValue> {
  const headers: Record<string, RawHeaderValue> = Object.create(null);

  for (const [key, value] of message.headerEntries) {
    const name = key.toString();
    const item = value ?? null;
    const current = headers[name];

    if (current === undefined) headers[name] = item;
    else if (Array.isArray(current)) current.push(item);
    else headers[name] = [current, item];
  }

  return headers;
}

/**
 * Decodes records: a value (and key, and each header) that reads as a JSON object or array
 * is parsed, other text stays a string, and a value starting with a zero byte (a schema
 * registry payload) stays a Buffer. `keepBinary` leaves the value as it came. On the native
 * wire a marked record's value is decoded with the codec instead, exactly; an unmarked one is
 * read as above.
 */
export class KafkaParser {
  private readonly keepBinary: boolean;
  private readonly maxMessageSize: number;

  constructor(
    config: KafkaParserConfig = {},
    private readonly wire: ResolvedWire = { wire: 'nest', codec: jsonCodec },
  ) {
    this.keepBinary = config.keepBinary ?? false;
    const max = config.maxMessageSize;

    this.maxMessageSize =
      max === undefined || max === null || Number.isNaN(max) ? KAFKA_DEFAULT_MAX_MESSAGE_SIZE : max;
  }

  /**
   * Throws KafkaMessageTooLargeError for a record past `maxMessageSize`, and an Error for one
   * this side can't read (another wire version or codec, or a value the codec can't decode).
   */
  parse(message: PlatformaticMessage): {
    message: KafkaMessage;
    raw: Record<string, RawHeaderValue>;
    /** How it was read: answered the same way. */
    reading: Readable;
  } {
    const raw = rawHeaders(message);
    const reading = kafkaReading(this.wire, raw);

    if (reading.kind === 'refused') throw new Error(reading.reason);

    const size = this.sizeOf(message, raw);

    if (size > this.maxMessageSize) throw new KafkaMessageTooLargeError(size);

    const headers: Record<string, unknown> = {};

    for (const [name, value] of Object.entries(raw))
      headers[name] = TRANSPORT_HEADERS.has(name)
        ? decodeAsString(value)
        : Array.isArray(value)
          ? value.map(decode)
          : decode(value);

    return {
      raw,
      reading,
      message: {
        key: message.key === undefined ? null : decode(message.key),
        value:
          reading.kind === 'native'
            ? isBytesRecord(raw)
              ? (message.value ?? null)
              : decodeValue(reading, message.value ?? null)
            : this.keepBinary
              ? (message.value ?? null)
              : decode(message.value ?? null),
        headers,
        offset: message.offset.toString(),
        timestamp: message.timestamp.toString(),
        topic: message.topic,
        partition: message.partition,
        size,
      },
    };
  }

  private sizeOf(message: PlatformaticMessage, headers: Record<string, RawHeaderValue>): number {
    let size = (message.key?.length ?? 0) + (this.keepBinary ? 0 : (message.value?.length ?? 0));

    for (const [name, value] of Object.entries(headers)) {
      size += name.length;

      for (const item of Array.isArray(value) ? value : [value]) size += item?.length ?? 0;
    }

    return size;
  }
}

/** A native record's value, decoded with its codec (a null value is null). */
function decodeValue({ codec }: Readable, value: Buffer | null): unknown {
  if (value === null) return null;

  try {
    return decodeBytes(codec, value);
  } catch (cause) {
    throw new Error(`KAFKA: a value that is not ${codecLabel(codec)}`, { cause });
  }
}

export function decode(value: Buffer | null | undefined): unknown {
  if (value === null || value === undefined) return null;

  if (value.length > 0 && value[0] === 0) return value;

  const text = value.toString();
  const first = text.charAt(0);

  if (first === '{' || first === '[') {
    try {
      return JSON.parse(text);
    } catch {
      // Not JSON after all: the text.
    }
  }

  return text;
}

function decodeAsString(value: RawHeaderValue): string | null {
  if (value === null) return null;

  // A repeated transport header: its values joined.
  return Array.isArray(value) ? value.map((v) => v?.toString() ?? '').join(',') : value.toString();
}
