/** An optional peer a package loads as it loads, for {@link requirePeer}. */
export interface PeerSpec {
  /** What needs the peer, as the app imports it: `bunavel/mongoose`. */
  readonly feature: string;
  /** The specifier that has to resolve: `mongoose`, `inngest/bun`. */
  readonly specifier: string;
  /** The packages to add. Default: the specifier's package. */
  readonly install?: readonly string[];
  /** Name the command for a dev dependency (`bun add -d`). */
  readonly dev?: boolean;
}
