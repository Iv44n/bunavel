/**
 * The slice of a Better Auth instance bunavel uses. Structural, so
 * `better-auth` stays an optional peer dependency. Results are typed `unknown`
 * and narrowed at runtime: Better Auth's endpoint generics vary with plugins
 * and versions, and matching them exactly would break on upgrades.
 * `hasPermission` exists with the organization plugin, `userHasPermission`
 * with the admin plugin.
 */
export interface BetterAuthLike {
  handler(req: Request): Promise<Response>;
  api: {
    getSession(input: { headers: Headers; returnHeaders: true }): Promise<unknown>;
    hasPermission?: (input: { headers: Headers; body: never }) => Promise<unknown>;
    userHasPermission?: (input: { headers?: Headers; body: never }) => Promise<unknown>;
  };
  /** Better Auth's options; only `basePath` is read. */
  options: unknown;
}
