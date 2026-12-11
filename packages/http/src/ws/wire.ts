/**
 * The gateway wire format, JSON text frames:
 *
 *   in:      { "event": string, "data"?: any, "id"?: string | number }
 *   reply:   { "event": <same>, "data": <value>, "id"?: <same id> }
 *   stream:  one reply per item, then { "event": <same>, "id"?: <same id>, "done": true }
 *   error:   { "event": "exception", "data": { "status": "error", "message": string, ... }, "id"?: <same id> }
 */

/** A message a client sent. */
export type WsInbound = { event: string; data: unknown; id: string | number | undefined };

/** Why a frame isn't a message (sent back as an `exception`). */
export const MALFORMED = 'Expected JSON {"event": string, "data"?: any, "id"?: string | number}';

/** Why a message's `id` is refused (sent back as an `exception`, without an id). */
export const BAD_ID = '"id" must be a string of up to 128 characters or a finite number';

/**
 * The message in a frame; undefined when it isn't one (MALFORMED), or BAD_ID when only its
 * `id` is wrong. An `id` of null is no id.
 */
export function parseInbound(raw: string | Buffer): WsInbound | typeof BAD_ID | undefined {
  let msg: unknown;

  try {
    msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString());
  } catch {
    return undefined;
  }

  if (typeof msg !== 'object' || msg === null) return undefined;

  const { event, data, id } = msg as { event?: unknown; data?: unknown; id?: unknown };

  if (typeof event !== 'string') return undefined;

  if (id === undefined || id === null) return { event, data, id: undefined };

  if (
    (typeof id === 'string' && id.length <= 128) ||
    (typeof id === 'number' && Number.isFinite(id))
  )
    return { event, data, id };

  return BAD_ID;
}

/** `{ event, data, id? }`. Throws what JSON.stringify throws (a BigInt, a cycle). */
export function frame(event: string, data: unknown, id: string | number | undefined): string {
  return JSON.stringify(id === undefined ? { event, data } : { event, data, id });
}

/** The end of a streamed reply: `{ event, id?, done: true }`. */
export function endFrame(event: string, id: string | number | undefined): string {
  return JSON.stringify(id === undefined ? { event, done: true } : { event, id, done: true });
}

/** The payload of an `exception` event. */
export type WsErrorPayload = { status: 'error'; message: string } & Record<string, unknown>;

export function exceptionFrame(payload: WsErrorPayload, id: string | number | undefined): string {
  return frame('exception', payload, id);
}
