import { InjectionToken } from '@bunavel/core';
import type { Connection, Model } from 'mongoose';
import type { MongooseConnectionManager } from './mongoose-connection-manager';
import type { MongooseTransactionHost } from './mongoose-transaction-host';

/** The name of the connection registered without one. */
export const DEFAULT_CONNECTION = 'default';

function tokenCache<T>(label: string): (name?: string) => InjectionToken<T> {
  const tokens = new Map<string, InjectionToken<T>>();

  return (name = DEFAULT_CONNECTION) => {
    let t = tokens.get(name);

    if (!t) tokens.set(name, (t = new InjectionToken<T>(`${label}(${name})`)));

    return t;
  };
}

const connectionTokens = tokenCache<Connection>('MongooseConnection');
const hostTokens = tokenCache<MongooseTransactionHost>('MongooseTransactionHost');
const managerTokens = tokenCache<MongooseConnectionManager>('MongooseConnectionManager');
const optionsTokens = tokenCache<unknown>('MongooseModuleOptions');
const modelTokens = new Map<string, InjectionToken<Model<unknown>>>();

/** The token of a connection: `inject(getConnectionToken('analytics'))`. */
export function getConnectionToken(name?: string): InjectionToken<Connection> {
  return connectionTokens(name);
}

/** The `MongooseTransactionHost` of a connection. */
export function getTransactionHostToken(name?: string): InjectionToken<MongooseTransactionHost> {
  return hostTokens(name);
}

/** The connection manager of a connection (lifecycle and health). */
export function getConnectionManagerToken(
  name?: string,
): InjectionToken<MongooseConnectionManager> {
  return managerTokens(name);
}

/**
 * The token of a model registered with `MongooseModule.forFeature([{ name, schema }])`:
 * `inject(getModelToken<Model<Cat>>('Cat'))`. The type exists only at compile time.
 */
export function getModelToken<M = Model<unknown>>(
  model: string,
  connection?: string,
): InjectionToken<M> {
  const key = `${connection ?? DEFAULT_CONNECTION}\u0000${model}`;
  let token = modelTokens.get(key);

  if (!token)
    modelTokens.set(
      key,
      (token = new InjectionToken(`MongooseModel(${model}, ${connection ?? DEFAULT_CONNECTION})`)),
    );

  return token as unknown as InjectionToken<M>;
}

/** @internal The resolved options of a connection (forRootAsync's factory result). */
export function getOptionsToken(name?: string): InjectionToken<unknown> {
  return optionsTokens(name);
}
