import type { ConnectOptions, Connection } from 'mongoose';
import { type Instrumentation, instrumentationHere } from '@bunavel/core/internal';
import type { MongooseFactoryOptions } from '../interfaces/mongoose-module-options.interface';
import type { Registration } from './claim-name';
import { traceCommands } from './command-spans';
import { mongoose } from './peers';
import { useSessionPlugin } from './session-plugin';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Connections being shut down: a lazy connection stops retrying in the background.
const stopped = new WeakSet<Connection>();

/** Stops a lazy connection's background retries (on shutdown). */
export function stopConnecting(connection: Connection): void {
  stopped.add(connection);
}

/**
 * Opens the connection and, unless `lazyConnection`, waits for it, retrying `retryAttempts`
 * times, so a bad URI fails boot naming the connection. When it fails, the connections the
 * app already opened are destroyed. A lazy connection retries in the background instead,
 * every `retryDelay`, until it connects or the app closes.
 */
export async function createConnection(
  options: MongooseFactoryOptions,
  registration: Registration,
  // Read where the provider is built (before any await): the app whose tracer gets spans.
  source: () => Instrumentation | undefined = instrumentationHere(),
): Promise<Connection> {
  const {
    uri,
    retryAttempts = 0,
    retryDelay = 3000,
    lazyConnection,
    connectionFactory,
    transactionAsyncLocalStorage = true,
    ...connectOptions
  } = options;
  const name = registration.name;

  if (transactionAsyncLocalStorage) mongoose.set('transactionAsyncLocalStorage', true);

  for (let attempt = 0; ; attempt++) {
    // Not connected yet: the plugin must be there before forFeature() compiles models.
    let connection = mongoose.createConnection();

    registration.track(connection);

    try {
      if (transactionAsyncLocalStorage) useSessionPlugin(connection);

      const opening = connection.openUri(uri, connectOptions);

      opening.catch(() => {}); // awaited below, or handled by keepConnecting
      traceCommands(connection, source);

      if (connectionFactory) {
        connection = await connectionFactory(connection, name);
        registration.track(connection);
      }

      if (lazyConnection) {
        void keepConnecting(connection, opening, uri, connectOptions, retryDelay, name, source);

        return connection;
      }

      await opening;

      return connection;
    } catch (error) {
      await connection.destroy().catch(() => {});

      if (attempt >= retryAttempts || lazyConnection) {
        await registration.failBoot();
        throw new Error(
          `MongooseModule: could not connect the "${name}" connection: ${(error as Error).message}`,
          { cause: error },
        );
      }

      await sleep(retryDelay);
    }
  }
}

/** A lazy connection's attempts, in the background; the first failure is a warning. */
async function keepConnecting(
  connection: Connection,
  opening: Promise<unknown>,
  uri: string,
  options: ConnectOptions,
  retryDelay: number,
  name: string,
  source: () => Instrumentation | undefined,
): Promise<void> {
  let attempt = opening;

  for (let failures = 0; ; failures++) {
    try {
      await attempt;

      return;
    } catch (error) {
      if (stopped.has(connection)) return;

      // Once per outage, not once per retry.
      if (failures === 0)
        process.emitWarning(
          `MongooseModule: the lazy "${name}" connection could not connect (${(error as Error).message}); retrying every ${retryDelay}ms`,
        );

      // Unref'd: background retries never keep the process alive on their own.
      await new Promise((resolve) => setTimeout(resolve, retryDelay).unref());

      if (stopped.has(connection)) return;

      attempt = connection.openUri(uri, options);
      traceCommands(connection, source);
    }
  }
}
