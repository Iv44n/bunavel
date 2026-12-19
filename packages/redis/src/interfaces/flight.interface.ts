/** One Cache.wrap() computing: what joins it, and whether a write made its result stale. */
export interface Flight {
  promise: Promise<unknown>;
  tags: readonly string[];
  stale: boolean;
}
