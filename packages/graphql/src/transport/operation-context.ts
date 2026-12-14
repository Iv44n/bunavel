import { Context } from '@bunavel/http';

/**
 * One graphql-ws operation's HTTP Context: the upgrade request's, with a `user`, a `state`
 * and (when the app has request-scoped providers) a request scope of its own, whose
 * `inject(REQUEST)` is this Context. A socket can stay open for hours, so the user is
 * resolved again for each operation (an AuthGuard after a sign-out or an expired session
 * refuses it), as each HTTP request resolves its own; within one operation it is resolved
 * once, shared by its resolvers.
 *
 * Shared with the connection: the request, its address (`ip()`), its `requestId` and its
 * abort state (so close() still waits for work an aborted resolver left running).
 */
export function operationContext(conn: Context): Context {
  const op = new Context(conn.req, conn.server, conn.route);

  op.ip = conn.ip;
  op.requestId = conn.requestId;
  op._call = conn._callAbort();

  return op;
}
