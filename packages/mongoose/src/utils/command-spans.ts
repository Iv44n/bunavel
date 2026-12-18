import type { Connection } from 'mongoose';
import type { CallEnd, Instrumentation, ObservedCall } from '@bunavel/core/internal';

/** The fields of the MongoDB driver's command monitoring events read here. */
interface CommandEvent {
  requestId: number;
  commandName: string;
  databaseName: string;
  address: string;
}

interface StartedEvent extends CommandEvent {
  command: Record<string, unknown>;
}

interface SucceededEvent extends CommandEvent {
  reply?: unknown;
}

interface FailedEvent extends CommandEvent {
  failure: unknown;
}

interface MonitoredClient {
  on(event: string, listener: (e: never) => void): unknown;
}

/** Clients whose commands are watched already: a connection reopened keeps its listeners. */
const watched = new WeakSet<object>();

/** `host:port` (`[::1]:27017` for IPv6) as `server.address` and `server.port`. */
function serverOf(address: string): { 'server.address'?: string; 'server.port'?: number } {
  const colon = address.lastIndexOf(':');
  const port = colon === -1 ? NaN : Number(address.slice(colon + 1));

  if (!Number.isInteger(port) || colon === address.length - 1)
    return { 'server.address': address || undefined };

  const host = address.slice(0, colon);

  return {
    'server.address': host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host,
    'server.port': port,
  };
}

/**
 * Commands whose first field names a collection (`{ find: 'users' }`). Others name something
 * else there (`{ usersInfo: 'jane' }`, `{ dropDatabase: 1 }`): no collection for them.
 */
const ON_COLLECTION = new Set([
  'find',
  'insert',
  'update',
  'delete',
  'findAndModify',
  'aggregate',
  'count',
  'distinct',
  'mapReduce',
  'createIndexes',
  'dropIndexes',
  'listIndexes',
  'create',
  'drop',
  'collMod',
  'validate',
  'collStats',
  'bulkWrite',
]);

/** The collection a command names: `{ find: 'users' }`, `{ getMore: id, collection: 'users' }`. */
function collectionOf(event: StartedEvent): string | undefined {
  if (event.commandName === 'getMore')
    return typeof event.command.collection === 'string' ? event.command.collection : undefined;

  if (!ON_COLLECTION.has(event.commandName)) return undefined;

  const named = event.command[event.commandName];

  return typeof named === 'string' ? named : undefined;
}

/**
 * A reply that came back `ok` but carries write errors (a duplicate key, E11000) or a write
 * concern error: the command failed, with the first error's code.
 */
function replyEnd(reply: unknown): CallEnd {
  const r = reply as {
    writeErrors?: Array<{ code?: unknown }>;
    writeConcernError?: { code?: unknown };
  } | null;
  const failure = r?.writeErrors?.[0] ?? r?.writeConcernError;

  if (!failure) return {};

  const code = failure.code;

  return {
    failed: true,
    attributes:
      typeof code === 'number' || typeof code === 'string'
        ? { 'db.response.status_code': String(code) }
        : undefined,
  };
}

function failedEnd(error: unknown): CallEnd {
  const code = (error as { code?: unknown } | null)?.code;

  return typeof code === 'number' || typeof code === 'string'
    ? { error, attributes: { 'db.response.status_code': String(code) } }
    : { error };
}

/**
 * Makes each command a connection's MongoDB client sends an observed `db` call, from the
 * driver's command monitoring events (`monitorCommands`): a CLIENT span under a
 * TelemetryModule tracer named `find users`, with `db.system.name: mongodb`,
 * `db.operation.name`, `db.collection.name`, `db.namespace` and the server, never the
 * command's documents or filters. Without a tracer each event costs one check. The driver
 * sends the events only with `monitorCommands: true`, which is opt-in: with it, the driver
 * also builds every reply's document for its event.
 */
export function traceCommands(
  connection: Connection,
  source: () => Instrumentation | undefined,
): void {
  const client = (connection as { client?: MonitoredClient }).client;

  if (!client || watched.has(client)) return;

  watched.add(client);

  const calls = new Map<number, ObservedCall>();

  client.on('commandStarted', (event: StartedEvent) => {
    const instrumentation = source();

    if (!instrumentation?.accepts('db')) return;

    const collection = collectionOf(event);
    const call = instrumentation.begin({
      kind: 'client',
      op: 'db',
      name: collection ? `${event.commandName} ${collection}` : event.commandName,
      attributes: {
        'db.system.name': 'mongodb',
        'db.namespace': event.databaseName,
        'db.operation.name': event.commandName,
        'db.collection.name': collection,
        ...serverOf(event.address),
      },
    });

    if (call) calls.set(event.requestId, call);
  });

  const end = (event: CommandEvent, result: CallEnd) => {
    const call = calls.get(event.requestId);

    if (!call) return;

    calls.delete(event.requestId);
    call.end(result);
  };

  client.on('commandSucceeded', (event: SucceededEvent) => end(event, replyEnd(event.reply)));
  // Commands in flight when the client closes get no reply: drop them.
  client.on('topologyClosed', () => calls.clear());
  client.on('commandFailed', (event: FailedEvent) => end(event, failedEnd(event.failure)));
}
