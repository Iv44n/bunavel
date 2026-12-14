import { followTransaction, type TransactionLink } from '@bunavel/core/internal';
import { transactionLookup, type PrismaTransactionHost } from '../prisma-transaction-host';
import type { PrismaTransactionConfig } from '../prisma.types';

type Callback = (tx: unknown) => unknown;
type Begin = (arg: unknown, config?: unknown) => unknown;

interface Link extends TransactionLink {
  host?: PrismaTransactionHost;
}

const none = (): undefined => undefined;

// Each transaction-aware client, to its link to the host it follows.
const links = new WeakMap<object, Link>();

/**
 * `client`, following the transactions of the `PrismaModule` client it is provided as: inside
 * one, each property read resolves on its transaction client (see `followTransaction()`).
 * `@InjectPrisma()` injects the module's client this way. Wrap a client you swap in for tests,
 * so it follows them too:
 *
 *   Test.createTestingModule(AppModule)
 *     .overrideProvider(getPrismaToken())
 *     .useValue(transactionAware(new PrismaClient({ adapter })))
 *
 * Inside a transaction:
 * - What only the client has (`$connect`, `$disconnect`, `$on`, `$extends`) is the client's.
 *   A client from `$extends()` doesn't follow transactions.
 * - `$transaction(fn)` and `$transaction([...queries])` are a savepoint, through the host: the
 *   injected client follows it in `fn`, and the queries run in order, all or none. They take
 *   no options (the transaction is already open).
 *
 * Outside one, `$transaction(fn, options)` starts a transaction through the host, so the
 * injected client follows it in `fn`; `$transaction([...])` is the client's batch.
 */
export function transactionAware<P extends object>(client: P): P {
  if (links.has(client)) return client;

  const link: Link = { current: none };

  const $transaction = (arg: unknown, config?: PrismaTransactionConfig): unknown => {
    const host = link.host;
    const begin = (client as unknown as { $transaction: Begin }).$transaction;

    if (!host) return begin.call(client, arg, config);

    const active = host.isTransactionActive();

    if (typeof arg !== 'function' && !active) return begin.call(client, arg, config);

    const options = active ? { propagation: 'nested' as const, config } : { config };

    return host.withTransaction(options, () =>
      typeof arg === 'function' ? (arg as Callback)(host.tx) : inOrder(arg as Iterable<unknown>),
    );
  };

  const stand = followTransaction(client, link, ['$transaction', $transaction]);

  links.set(stand, link);

  return stand;
}

/** @internal Points a transaction-aware client at the host whose transactions it follows. */
export function linkHost(client: object, host: PrismaTransactionHost): void {
  const link = links.get(client);

  if (!link) return;

  link.host = host;
  link.current = transactionLookup(host);
}

/** Batch queries made in a transaction: they run in it as each is awaited, in order. */
async function inOrder(queries: Iterable<unknown>): Promise<unknown[]> {
  const results: unknown[] = [];

  for (const query of queries) results.push(await query);

  return results;
}
