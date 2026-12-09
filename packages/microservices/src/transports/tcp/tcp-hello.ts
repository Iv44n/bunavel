import type { Codec } from '../../interfaces/codec.interface';
import { RpcConnectionError } from '../../exceptions/client.errors';
import { withTimeout } from '../../utils/with-timeout';
import { codecLabel, decodeBytes } from '../../wire/codec-io';
import { jsonCodec } from '../../wire/json-codec';

const BOM = 0xfeff;
import { FrameError } from './frame-decoder';
import { encodeNativeFrame, FrameKind, frameBytes, PREAMBLE } from './native-frames';

/**
 * The hello each side sends after its preamble, as JSON: the client names its codec (by
 * content type); the server agrees, or answers with the error that ends the connection.
 */
export interface Hello {
  codec?: string;
  error?: string;
}

/** The preamble, then a hello frame: what each side of a native connection sends first. */
export function opening(hello: Hello): Uint8Array {
  const frame = frameBytes(encodeNativeFrame(FrameKind.HELLO, JSON.stringify(hello)));
  const out = new Uint8Array(PREAMBLE.length + frame.length);
  out.set(PREAMBLE);
  out.set(frame, PREAMBLE.length);
  return out;
}

/** A hello frame's payload. Throws FrameError on one that isn't a hello. */
export function readHello(kind: number, payload: Uint8Array): Hello {
  if (kind !== FrameKind.HELLO) throw new FrameError('Expected the hello frame first');
  let hello: unknown;
  try {
    hello = decodeBytes(jsonCodec, payload);
  } catch {
    throw new FrameError('Invalid JSON in the hello frame');
  }
  if (typeof hello !== 'object' || hello === null) throw new FrameError('Invalid hello frame');
  return hello as Hello;
}

/** Why a client's hello can't be served with `codec`, if it can't. */
export function refuseHello(hello: Hello, codec: Codec): string | undefined {
  if (hello.codec === codec.contentType) return undefined;
  return `TCP: the client encodes as "${String(hello.codec)}"; this server's codec "${codec.name}" reads "${codec.contentType}"`;
}

/**
 * A frame's payload decoded with `codec` (a binary codec gets bytes of its own: the payload
 * is a view into the reader's buffer). Throws FrameError on one it can't decode.
 */
export function decodePayload(codec: Codec, bytes: Buffer, start: number, end: number): unknown {
  try {
    // Text straight out of the read buffer, without a view per frame.
    if (codec.binary) return codec.decode(bytes.slice(start, end));
    const text = bytes.toString('utf8', start, end);
    return codec.decode(codec === jsonCodec && text.charCodeAt(0) === BOM ? text.slice(1) : text);
  } catch {
    throw new FrameError(`Invalid ${codecLabel(codec).replaceAll('"', '')} in frame`);
  }
}

/** The native wire's hello from the server, waited for while connecting. */
export class HelloWait {
  private readonly done = Promise.withResolvers<void>();
  private settled = false;

  constructor(private readonly where: string) {
    // Settled before anyone waits (a refusal in the first read): not unhandled.
    this.done.promise.catch(() => {});
  }

  /** The server answered (`error`: it refused), or the connection failed first. */
  settle(error?: Error): void {
    if (this.settled) return;
    this.settled = true;
    if (error) this.done.reject(error);
    else this.done.resolve();
  }

  /** Rejects with unanswered() when no hello comes within `ms`. */
  async wait(ms: number): Promise<void> {
    const timedOut = Symbol('timeout');
    if ((await withTimeout(this.done.promise, ms, timedOut)) === timedOut) {
      this.settle(this.unanswered());
      await this.done.promise;
    }
  }

  unanswered(): RpcConnectionError {
    return new RpcConnectionError(
      `${this.where} did not answer the bunavel hello; a @nestjs/microservices server needs wire: 'nest'`,
    );
  }
}
