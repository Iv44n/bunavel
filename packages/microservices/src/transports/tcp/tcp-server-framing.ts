import type { WritePacket } from '../../interfaces/packet.interface';
import { serializeReply } from '../../server/reply-errors';
import { jsonCodec } from '../../wire/json-codec';
import type { ResolvedWire } from '../../wire/resolve-wire';
import { FrameDecoder, FrameError } from './frame-decoder';
import { encodeNativeFrame, NativeFrameDecoder, PREAMBLE, replyKind, takes } from './native-frames';
import type { SocketWriter } from './socket-writer';
import { decodePayload, opening, readHello, refuseHello } from './tcp-hello';

/**
 * How a server connection is framed. On the 'nest' wire, always `<length>#<json>`. On the
 * native one, chosen by the peer's first byte: `\0` opens the native framing (a preamble and
 * hello, then binary frames), anything else is a client of the 'nest' wire, read and answered
 * in its format.
 */
export class ServerFraming {
  private nest: FrameDecoder | undefined;
  private native: NativeFrameDecoder | undefined;
  private greeted = false;
  /** The hello was refused: what the peer sends next is ignored, the connection ends. */
  refused = false;

  constructor(
    private readonly wire: ResolvedWire,
    private readonly maxLength: number,
    private readonly writer: SocketWriter,
    /** The client's hello was refused (another codec): `reason` was sent back to it. */
    private readonly onRefused: (reason: string) => void,
  ) {
    if (wire.wire === 'nest') this.nest = new FrameDecoder(maxLength);
  }

  /** The connection speaks the native wire (known once its first byte arrived). */
  get isNative(): boolean {
    return this.native !== undefined;
  }

  get hasBuffered(): boolean {
    return (this.nest ?? this.native)?.hasBuffered ?? false;
  }

  push(chunk: Uint8Array): void {
    if (chunk.length === 0 || this.refused) return;

    if (!this.nest && !this.native) {
      if (chunk[0] === PREAMBLE[0]) this.native = new NativeFrameDecoder(this.maxLength);
      else this.nest = new FrameDecoder(this.maxLength);
    }

    if (this.nest) this.nest.push(chunk);
    else this.native!.push(chunk);
  }

  /** Hands each whole message to `onMessage` (see FrameDecoder.read). Throws FrameError. */
  read(onMessage: (message: unknown) => boolean | void): void {
    if (this.refused) return;

    if (this.nest) return this.nest.read(onMessage);

    this.native?.read((kind, bytes, start, end) => {
      if (!this.greeted) return this.greet(kind, bytes.subarray(start, end));

      if (!takes('server', kind)) throw new FrameError(`Unexpected frame kind ${kind}`);

      return onMessage(decodePayload(this.wire.codec, bytes, start, end));
    });
  }

  /**
   * Writes a reply in the connection's framing; false when the writer is closed. A stream's
   * items (`more`) may be joined into fewer writes.
   */
  write(packet: WritePacket, more: boolean): boolean {
    if (!this.native) return this.writer.writeFrame(serializeReply(packet, jsonCodec), more);

    const payload = serializeReply(packet, this.wire.codec);

    return this.writer.write(encodeNativeFrame(replyKind(packet), payload), more);
  }

  private greet(kind: number, payload: Uint8Array): boolean {
    const hello = readHello(kind, payload);
    const reason = refuseHello(hello, this.wire.codec);

    this.greeted = true;

    if (reason === undefined) {
      this.writer.write(opening({ codec: this.wire.codec.contentType }));

      return true;
    }

    this.refused = true;
    this.writer.write(opening({ error: reason }));
    this.onRefused(reason);

    return false;
  }
}
