/** A remembered request id is forgotten between this and twice this many ms later. */
const DEFAULT_SPAN = 10_000;
/** Ids remembered by one generation at most (over all channels): past it, the next begins. */
const DEFAULT_CAPACITY = 100_000;

/**
 * The requests a Redis server took lately, so the same one delivered twice (a client that
 * published it again because PUBLISH counted no receiver while one did get it) is handled
 * once. Clients publish a request again only within seconds of connecting, so an id is
 * remembered for at least `span` ms (10 s) and, with sparse traffic, up to about 3 × `span`;
 * above about `capacity` / `span` ids a second, only the last `capacity` to 2 × `capacity`
 * ids are kept. A client that reuses ids (one that counts from 1 after a restart) is not
 * refused for long. Two generations of ids: the
 * current one, and the one before, dropped whole when the current one is `span` ms old or
 * holds `capacity` ids, so each lookup costs O(1) whatever the load.
 */
export class RecentRequests {
  private current = new Set<string>();
  private previous = new Set<string>();
  private startedAt: number;

  constructor(
    private readonly span = DEFAULT_SPAN,
    private readonly capacity = DEFAULT_CAPACITY,
    private readonly now: () => number = Date.now,
  ) {
    this.startedAt = now();
  }

  /** False the first time `id` comes on `channel` (lately), true when it comes again. */
  repeated(channel: string, id: unknown): boolean {
    if (typeof id !== 'string' && typeof id !== 'number') return false;

    const key = `${channel}\n${id}`;
    const now = this.now();

    if (now - this.startedAt >= this.span || this.current.size >= this.capacity) {
      // Older than two spans: the previous generation is gone too.
      this.previous = now - this.startedAt >= 2 * this.span ? new Set() : this.current;
      this.current = new Set();
      this.startedAt = now;
    }

    if (this.current.has(key) || this.previous.has(key)) return true;

    this.current.add(key);

    return false;
  }
}
