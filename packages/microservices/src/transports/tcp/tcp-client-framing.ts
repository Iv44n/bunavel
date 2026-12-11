import type { ControlPacket } from '../../interfaces/packet.interface';
import type { OutgoingEvent, OutgoingRequest } from '../../interfaces/transport.interface';
import { jsonCodec } from '../../wire/json-codec';
import type { ResolvedWire } from '../../wire/resolve-wire';
import { FrameDecoder, FrameError } from './frame-decoder';
import { clientKind, encodeNativeFrame, NativeFrameDecoder, takes } from './native-frames';
import type { SocketWriter } from './socket-writer';
import { decodePayload, opening, readHello } from './tcp-hello';

type Outgoing = OutgoingRequest | OutgoingEvent | ControlPacket;

/**
 * How a client connection is framed: `<length>#<json>` on the 'nest' wire; on the native one
 * a preamble and hello, then binary frames. One per connection.
 */
export class ClientFraming {
  private readonly nest: FrameDecoder | undefined;
  private readonly native: NativeFrameDecoder | undefined;
  private greeted = false;

  constructor(
    private readonly wire: ResolvedWire,
    maxLength: number,
    /** The server's hello: undefined when it agreed, else why the connection can't be used. */
    private readonly onHello: (error: string | undefined) => void,
  ) {
    if (wire.wire === 'nest') this.nest = new FrameDecoder(maxLength);
    else this.native = new NativeFrameDecoder(maxLength);
  }

  /** What the client sends first, before any message (the native wire's preamble and hello). */
  get opening(): Uint8Array | undefined {
    return this.native ? opening({ codec: this.wire.codec.contentType }) : undefined;
  }

  /** Reads what arrived, handing each reply to `onReply`. Throws FrameError. */
  push(chunk: Uint8Array, onReply: (message: unknown) => void): void {
    if (this.nest) return this.nest.push(chunk, onReply);

    this.native!.push(chunk, (kind, bytes, start, end) => {
      if (!this.greeted) {
        this.greeted = true;
        this.onHello(readHello(kind, bytes.subarray(start, end)).error);

        return;
      }

      if (!takes('client', kind)) throw new FrameError(`Unexpected frame kind ${kind}`);

      onReply(decodePayload(this.wire.codec, bytes, start, end));
    });
  }
}

/**
 * A packet encoded for `wire`: the JSON of a `<length>#<json>` frame ('nest'), or a whole
 * native frame. Encoded before the connection is there, so what the codec can't hold throws
 * at once.
 */
export function encodeOutgoing(wire: ResolvedWire, packet: Outgoing): string | Uint8Array {
  if (wire.wire === 'nest') return jsonCodec.encode(packet);

  return encodeNativeFrame(clientKind(packet), wire.codec.encode(packet));
}

/** Writes what encodeOutgoing() made for `wire`; false when the writer is closed. */
export const writeOutgoing = (
  writer: SocketWriter,
  wire: ResolvedWire,
  encoded: string | Uint8Array,
): boolean => (wire.wire === 'nest' ? writer.writeFrame(encoded as string) : writer.write(encoded));
