import type { ControlPacket } from '../interfaces/packet.interface';
import type { StreamPeer } from '../interfaces/transport.interface';
import { STREAM_CREDIT_TIMEOUT, STREAM_HANDSHAKE_TIMEOUT } from '../microservices.constants';

/**
 * Why a stream stopped early: the client cancelled it, its connection is gone, no credit
 * came for the credit timeout, or the server is closing. The last two are answered with an
 * error; the first two have nobody to answer.
 */
export type StreamEnd = 'cancelled' | 'gone' | 'timeout' | 'closing';

export interface FlowTimeouts {
  /** ms a paced stream waits for credit before it is stopped. */
  credit: number;
  /** ms a paced stream waits, its first credit spent, for the client's first ControlPacket. */
  handshake: number;
}

/**
 * One streamed reply the server can stop (cancel, a closed connection, shutdown) and, if the
 * client asked (`credit`), pace. On the 'nest' wire the client's first ControlPacket proves
 * the way back works; until it comes the first `credit` items go out, then the stream waits
 * for it at most `handshake` ms and goes on unpaced: a client or server that may not use the
 * control channel (a broker's permissions) still gets the whole stream. A grant arriving
 * later paces it again. A native client always paces (`known`) and answers the first item at
 * once, so its stream counts the `handshake` ms from the first item, not from when the first
 * credit is spent: a way back that works is never waited on, and one that doesn't (a refused
 * control channel) costs about a second, then the stream goes on unpaced (`onFallback`).
 * Grants are cumulative (the total the client allows), so a repeated or reordered one is
 * harmless.
 */
export class StreamFlow {
  private sent = 0;
  private allowed: number;
  private handshaken = false;
  /** When the first item was taken (performance.now()). */
  private firstAt = 0;
  private unpaced: boolean;
  private end: StreamEnd | undefined;
  private wake: (() => void) | undefined;
  private onEnd: Array<(end: StreamEnd) => void> = [];
  private markDone!: () => void;
  /** Resolves once the stream's reply loop is over (StreamFlows.close()). */
  readonly done = new Promise<void>((resolve) => (this.markDone = resolve));

  /**
   * `credit`: items the client asked for (undefined: not paced, only stoppable).
   * `address`: where the client sends ControlPackets, told on the first item (`flow`).
   */
  constructor(
    readonly credit: number | undefined,
    readonly address: string | undefined,
    private readonly timeouts: FlowTimeouts,
    /** The client is known to pace (the native wire): the handshake counts from item one. */
    private readonly known = false,
    /** A known client's stream went on unpaced: its credit never came. */
    private readonly onFallback?: () => void,
  ) {
    this.allowed = credit ?? 0;
    this.unpaced = credit === undefined;
  }

  /** How the stream stopped early, if it did. */
  get ended(): StreamEnd | undefined {
    return this.end;
  }

  /** Resolves when the stream is stopped (never, if it isn't). */
  stopped(): Promise<StreamEnd> {
    if (this.end) return Promise.resolve(this.end);

    return new Promise((resolve) => this.onEnd.push(resolve));
  }

  /** True once an item may go out (counting it), false if the stream was stopped. */
  take(): boolean | Promise<boolean> {
    if (this.end) return false;

    if (this.sent === 0) this.firstAt = performance.now();

    if (this.unpaced || this.sent < this.allowed) {
      this.sent++;

      return true;
    }

    return this.waitForCredit();
  }

  private async waitForCredit(): Promise<boolean> {
    while (!this.end && !this.unpaced && this.sent >= this.allowed) {
      const handshake = !this.handshaken;
      let ms = handshake ? this.timeouts.handshake : this.timeouts.credit;

      if (handshake && this.known)
        ms = Math.max(0, this.firstAt + this.timeouts.handshake - performance.now());

      const waited = await this.sleep(ms);

      if (waited || this.end) continue;

      // The client never answered: its way back doesn't work. Go on as an unpaced stream.
      if (handshake && !this.handshaken) {
        this.unpaced = true;

        if (this.known) this.onFallback?.();
      } else this.stop('timeout');
    }

    if (this.end) return false;

    this.sent++;

    return true;
  }

  /** Resolves true when woken (credit, a stop), false after `ms`. */
  private sleep(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wake = undefined;
        resolve(false);
      }, ms);

      timer.unref?.();

      this.wake = () => {
        clearTimeout(timer);
        this.wake = undefined;
        resolve(true);
      };
    });
  }

  /** A ControlPacket's credit: the total number of items the client allows. */
  grant(total: number): void {
    this.handshaken = true;

    // A handshake late past the fallback paces the stream again: grants are totals.
    if (this.credit !== undefined) this.unpaced = false;

    if (total > this.allowed) this.allowed = total;

    this.wake?.();
  }

  /** @internal The reply loop is over. */
  finished(): void {
    this.markDone();
  }

  stop(end: StreamEnd): void {
    if (this.end) return;

    this.end = end;
    this.wake?.();

    for (const resolve of this.onEnd.splice(0)) resolve(end);
  }
}

const isCount = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** A packet with an id and credit or a cancel, and no pattern: a ControlPacket. */
export function isControlPacket(raw: unknown): raw is ControlPacket {
  if (typeof raw !== 'object' || raw === null || 'pattern' in raw) return false;

  const p = raw as Partial<ControlPacket>;

  return (
    (typeof p.id === 'string' || typeof p.id === 'number') &&
    (isCount(p.credit) || p.isDisposed === true)
  );
}

/** The credit a request asks for, if it asks for pacing. */
export function creditOf(raw: unknown): number | undefined {
  const credit = (raw as { credit?: unknown }).credit;

  return isCount(credit) ? credit : undefined;
}

/** The streams in flight that can be stopped (and paced), per peer: ids are unique per client. */
export class StreamFlows {
  private readonly byPeer = new Map<StreamPeer, Map<string | number, StreamFlow>>();

  constructor(
    private readonly timeouts: FlowTimeouts = {
      credit: STREAM_CREDIT_TIMEOUT,
      handshake: STREAM_HANDSHAKE_TIMEOUT,
    },
    /** Told, once, that a native client's stream went on unpaced (its credit never came). */
    private readonly warn?: (message: string) => void,
  ) {}

  private warned = false;

  private readonly onNativeFallback = (): void => {
    if (this.warned) return;

    this.warned = true;
    this.warn?.(
      `a native client's stream got no credit within ${this.timeouts.handshake}ms of its first item and goes on unpaced; its control channel may be refused (logged once)`,
    );
  };

  /** Streams in flight. */
  get size(): number {
    let n = 0;

    for (const flows of this.byPeer.values()) n += flows.size;

    return n;
  }

  /** `credit` paces it; the peer's `controlAddress`, if any, is told to the client. */
  open(peer: StreamPeer, id: string | number, credit: number | undefined): StreamFlow {
    let flows = this.byPeer.get(peer);

    if (!flows) this.byPeer.set(peer, (flows = new Map()));

    const address = (peer as { controlAddress?: unknown }).controlAddress;
    // A paced stream needs a way back: a connection, or an address to send ControlPackets to.
    const paceable = typeof address === 'string' ? address !== '' : true;
    const flow = new StreamFlow(
      paceable ? credit : undefined,
      typeof address === 'string' && address !== '' ? address : undefined,
      this.timeouts,
      (peer as { native?: unknown }).native === true,
      this.onNativeFallback,
    );

    // A repeated id replaces the earlier flow: its stream keeps its own object.
    flows.set(id, flow);

    return flow;
  }

  /** The stream ended: forget it (unless a later request took its id). */
  close(peer: StreamPeer, id: string | number, flow: StreamFlow): void {
    flow.finished();
    const flows = this.byPeer.get(peer);

    if (flows?.get(id) !== flow) return;

    flows.delete(id);

    if (flows.size === 0) this.byPeer.delete(peer);
  }

  /** A ControlPacket from `peer`; one for a stream that ended (or never was) is ignored. */
  control(peer: StreamPeer, packet: ControlPacket): void {
    const flow = this.byPeer.get(peer)?.get(packet.id);

    if (!flow) return;

    if (packet.isDisposed) flow.stop('cancelled');
    else if (packet.credit) flow.grant(packet.credit);
  }

  /** The peer is gone: stop its streams. */
  release(peer: StreamPeer): void {
    const flows = this.byPeer.get(peer);

    if (!flows) return;

    this.byPeer.delete(peer);

    for (const flow of flows.values()) flow.stop('gone');
  }

  /**
   * Stop every stream (the server closes): their clients get an error. Resolves once their
   * reply loops are over.
   */
  closeAll(): Promise<void> {
    const stopped: Array<Promise<void>> = [];

    // Deleting the current key while iterating a Map is safe.
    for (const [peer, flows] of this.byPeer) {
      this.byPeer.delete(peer);

      for (const flow of flows.values()) {
        flow.stop('closing');
        stopped.push(flow.done);
      }
    }

    return Promise.all(stopped).then(() => {});
  }
}

/**
 * The peer of a transport's native clients, beside `peer` (its clients of the 'nest' wire):
 * the same control address, always current, and `native: true`.
 */
export function nativePeer(peer: { controlAddress: string }): {
  readonly controlAddress: string;
  readonly native: true;
} {
  return {
    get controlAddress() {
      return peer.controlAddress;
    },
    native: true,
  };
}
