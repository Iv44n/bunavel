import type { WritePacket } from '../interfaces/packet.interface';
import type { ClientTransport } from '../interfaces/transport.interface';

/**
 * The client's side of a paced streamed reply. The request asked for `credit` items; once
 * the server says it paces (`flow` on its first item), the client answers at once with its
 * credit (the handshake: until it arrives the server doesn't hold the stream back, so a
 * control channel a broker refuses leaves the stream unpaced, not stuck). Then every half
 * window the consumer reads is granted back. Grants are cumulative: the total number of
 * items allowed, so one lost or repeated does no harm, and resend() repeats the last.
 * ControlPackets go only to a server that sent `flow`: one that doesn't pace never gets a
 * packet it doesn't know.
 */
export class StreamPacing {
  private paced = false;
  /** Where ControlPackets go, if the server named an address. */
  private address: string | undefined;
  /** Items the server may send in all (the last grant). */
  private granted: number;
  private received = 0;
  private consumed = 0;
  /** `consumed` when credit was last granted. */
  private grantedAt = 0;

  constructor(
    private readonly transport: ClientTransport,
    private readonly id: string,
    private readonly pattern: string,
    private readonly credit: number,
  ) {
    this.granted = credit;
  }

  /** The server paces the stream (it sent `flow`). */
  get isPaced(): boolean {
    return this.paced;
  }

  /**
   * A packet arrived; true if the server has now used all its credit, so it waits for the
   * consumer, not the other way round (the request's timeout doesn't run meanwhile).
   */
  arrived(packet: WritePacket): boolean {
    const flow = packet.flow;

    if (flow === true || typeof flow === 'string') {
      const address = typeof flow === 'string' ? flow : undefined;

      if (!this.paced) {
        this.paced = true;
        this.address = address;
        this.send({ id: this.id, credit: this.granted });
      } else if (address !== this.address) {
        // A second server answered (Redis delivers a request to every subscriber): only the
        // first is paced, the others are stopped.
        this.transport.control?.(
          { id: this.id, isDisposed: true },
          { pattern: this.pattern, address },
        );
      }
    }

    if (packet.isDisposed || packet.err) return false;

    this.received++;

    return this.paced && this.received >= this.granted;
  }

  /** The consumer read an item; true if credit went back to the server. */
  pulled(): boolean {
    this.consumed++;

    if (!this.paced || this.consumed - this.grantedAt < Math.max(1, Math.floor(this.credit / 2)))
      return false;

    this.grantedAt = this.consumed;
    this.granted = this.consumed + this.credit;
    this.send({ id: this.id, credit: this.granted });

    return true;
  }

  /** The consumer waits and nothing comes: send the last grant again (it may have been lost). */
  resend(): void {
    if (this.paced) this.send({ id: this.id, credit: this.granted });
  }

  /** The request was given up before its end: tell a pacing server to stop its source. */
  cancel(): void {
    if (this.paced) this.send({ id: this.id, isDisposed: true });
  }

  private send(packet: { id: string; credit?: number; isDisposed?: true }): void {
    this.transport.control?.(packet, { pattern: this.pattern, address: this.address });
  }
}
