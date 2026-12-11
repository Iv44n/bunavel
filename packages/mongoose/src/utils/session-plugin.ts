import type { ClientSession, Connection, Document, Schema } from 'mongoose';

/** Mongoose's `transactionAsyncLocalStorage` store: `{ session }` inside `connection.transaction()`. */
export type MongooseStore = { session?: ClientSession | null };

interface AlsHolder {
  transactionAsyncLocalStorage?: { getStore(): MongooseStore | undefined };
}

/** The session Mongoose's AsyncLocalStorage carries in this async context, if any. */
export function storeOf(connection: Connection): MongooseStore | undefined {
  return (connection.base as unknown as AlsHolder).transactionAsyncLocalStorage?.getStore();
}

// The documents the plugin gave a session to, so it can be taken back once the transaction
// is over (a later save would otherwise use the ended session), and the session each was given.
const attached = new WeakMap<ClientSession, Set<Document>>();
const given = new WeakMap<Document, ClientSession>();

/** The live transaction session of this connection in this async context, if any. */
function liveSession(connection: Connection): ClientSession | undefined {
  const session = storeOf(connection)?.session;

  if (!session || session.hasEnded || !session.inTransaction()) return undefined;

  // Another connection's transaction: its session belongs to another client.
  const client = (session as unknown as { client?: unknown }).client;

  return client === connection.getClient() ? session : undefined;
}

/**
 * A connection plugin, so every model compiled on the connection gets it: `save()` of a
 * document inside a transaction takes the transaction's session. Mongoose's
 * AsyncLocalStorage passes the session to the save, but without `doc.$session()` Mongoose
 * doesn't track the document, so when the driver retries the transaction the document's
 * changes aren't reset, and the retried save writes nothing (or a new document is "not
 * found"). With the session on the document, Mongoose resets it between attempts. A session
 * the plugin gave follows the context of the next save: another transaction's, or none.
 */
export function useSessionPlugin(connection: Connection): void {
  connection.plugin((schema: Schema) => {
    schema.pre(
      'save',
      function (this: Document & { $isSubdocument?: boolean }, ...args: unknown[]) {
        if (this.$isSubdocument) return;

        const own = this.$session();

        // A session the caller set (on the document, or `save({ session })`) is theirs.
        if (own && given.get(this) !== own) return;

        const options = args.find((a) => typeof a === 'object' && a !== null);

        if (options && Object.hasOwn(options, 'session')) return;

        const session = liveSession(connection);

        if (own === session) return;

        if (!session) {
          this.$session(null);
          given.delete(this);

          return;
        }

        this.$session(session);
        given.set(this, session);
        let docs = attached.get(session);

        if (!docs) attached.set(session, (docs = new Set()));

        docs.add(this);
      },
    );
  });
}

/** Takes the session back from the documents the plugin gave it to. */
export function detachSession(session: ClientSession | undefined): void {
  if (!session) return;

  for (const doc of attached.get(session) ?? [])
    if (doc.$session() === session) {
      doc.$session(null);
      given.delete(doc);
    }

  attached.delete(session);
}
