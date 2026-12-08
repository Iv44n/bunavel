import type { ConnectOptions, Connection } from 'mongoose';

/** `MongooseModule.forRoot(uri, options)`: Mongoose's `ConnectOptions` plus this module's. */
export interface MongooseModuleOptions extends ConnectOptions {
  /**
   * Name a second connection; inject it with `getConnectionToken(name)`, and register its
   * models with `forFeature(models, name)`. Default `'default'`.
   */
  connectionName?: string;
  /** Times to retry connecting at boot before failing. Default 0. */
  retryAttempts?: number;
  /** ms between those retries. Default 3000. */
  retryDelay?: number;
  /** Don't wait for the connection at boot (Mongoose connects in the background). */
  lazyConnection?: boolean;
  /** Called with the connection once it is created (add plugins, listeners...). */
  connectionFactory?: (connection: Connection, name: string) => Connection | Promise<Connection>;
  /**
   * Turn on Mongoose's `transactionAsyncLocalStorage`, so every query inside a host
   * transaction uses its session without `{ session }`. It is a setting of the `mongoose`
   * instance, shared by its connections. Default true.
   */
  transactionAsyncLocalStorage?: boolean;
}

/** What forRootAsync's factory returns: the URI with the options. */
export interface MongooseFactoryOptions extends Omit<MongooseModuleOptions, 'connectionName'> {
  uri: string;
}
