import { RpcConnectionError } from '../../exceptions/client.errors';
import type { WritePacket } from '../../interfaces/packet.interface';
import type { ResolvedWire } from '../../wire/resolve-wire';
import type { NatsMsg } from './nats-connection';
import { readReply } from './nats-marker';
import { toReply } from './nats-packets';

/**
 * What a message on the inbox of request `id` (published on `pattern`) is for it: a reply
 * packet, an error that ends it, or nothing (a reply carrying another request's id).
 */
export function readInbox(
  wire: ResolvedWire,
  msg: NatsMsg,
  id: string,
  pattern: string,
): { packet: WritePacket } | { error: Error } | undefined {
  // The NATS server's "no responders" status (503) has no body: only an empty message can
  // be one (so other replies' headers aren't parsed for it).
  if (msg.data.length === 0)
    return {
      error: new RpcConnectionError(
        `Empty response. There are no subscribers listening to that message ("${pattern}")`,
      ),
    };

  const read = readReply(wire, msg);

  if ('error' in read) return read;

  const value = read.value;
  const packet = toReply(value);

  // A server sends the request's id back; a reply carrying another one isn't ours.
  if (packet.id !== undefined && packet.id !== id) return undefined;

  return { packet };
}
