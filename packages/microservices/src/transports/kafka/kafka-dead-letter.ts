import { KafkaDeadLetterHeaders } from './kafka.constants';
import type { PlatformaticMessage, ProducedMessage } from './kafka-package';

/** A short text for an error as thrown (or as replied), for logs and headers. */
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;

  if (typeof error === 'string') return error;

  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

/**
 * The record a given-up event becomes on the dead-letter topic: its key, value and headers
 * as they arrived, plus where it came from, the error and the number of attempts.
 */
export function deadLetterRecord(
  topic: string,
  message: PlatformaticMessage,
  error: unknown,
  attempts: number,
): ProducedMessage {
  const headers = new Map<Buffer, Buffer>();

  for (const [key, value] of message.headerEntries)
    headers.set(Buffer.from(key), value ?? Buffer.alloc(0));

  const add = (name: string, value: string) => headers.set(Buffer.from(name), Buffer.from(value));

  add(KafkaDeadLetterHeaders.TOPIC, message.topic);
  add(KafkaDeadLetterHeaders.PARTITION, String(message.partition));
  add(KafkaDeadLetterHeaders.OFFSET, String(message.offset));
  add(KafkaDeadLetterHeaders.ERROR, describeError(error));
  add(KafkaDeadLetterHeaders.ATTEMPTS, String(attempts));
  const out: ProducedMessage = { topic, value: message.value ?? null, headers };

  if (message.key !== undefined && message.key !== null) out.key = message.key;

  return out;
}
