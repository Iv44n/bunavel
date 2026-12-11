import { InjectionToken, type Provider, type Token } from '@bunavel/core';
import type { Connection, Model } from 'mongoose';
import type { ModelDefinition } from './interfaces/model-definition.interface';
import type { MongooseFactoryOptions } from './interfaces/mongoose-module-options.interface';
import { MongooseConnectionManager } from './mongoose-connection-manager';
import { MongooseTransactionHost } from './mongoose-transaction-host';
import {
  DEFAULT_CONNECTION,
  getConnectionManagerToken,
  getConnectionToken,
  getModelToken,
  getOptionsToken,
  getTransactionHostToken,
} from './mongoose.constants';
import { Registration } from './utils/claim-name';
import { createConnection } from './utils/create-connection';

/** The tokens one connection exports: the connection, its transaction host and its manager. */
export function rootExports(name: string | undefined): Token[] {
  return [getConnectionToken(name), getTransactionHostToken(name), getConnectionManagerToken(name)];
}

/** The providers of one connection. `options` resolves its (validated) options. */
export function rootProviders(name: string | undefined, options: Provider): Provider[] {
  const label = name ?? DEFAULT_CONNECTION;
  const token = getConnectionToken(name);
  // Not exported: built (in its module's context) before the connection, which injects it.
  const registration = new InjectionToken<Registration>(`MongooseRegistration(${label})`);

  return [
    options,
    {
      provide: registration,
      useClass: class MongooseRegistration extends Registration {
        constructor() {
          super(label);
        }
      },
    },
    {
      provide: token,
      useFactory: (opts: MongooseFactoryOptions, reg: Registration) => createConnection(opts, reg),
      inject: [getOptionsToken(name), registration],
    },
    {
      provide: getTransactionHostToken(name),
      useFactory: (connection: Connection) => new MongooseTransactionHost(label, connection),
      inject: [token],
    },
    {
      provide: getConnectionManagerToken(name),
      useFactory: (connection: Connection) => new MongooseConnectionManager(label, connection),
      inject: [token],
    },
  ];
}

/**
 * The model of a definition on a connection, compiled once (a second import reuses it), with
 * its discriminators, added to a reused model too. Reusing a name with another schema keeps
 * the first, with a warning.
 */
function compile(connection: Connection, definition: ModelDefinition): Model<unknown> {
  const { name, schema, collection, discriminators = [] } = definition;
  const existing = connection.models[name] as Model<unknown> | undefined;

  if (existing?.schema !== undefined && existing.schema !== schema)
    process.emitWarning(
      `MongooseModule.forFeature(): model "${name}" is already compiled on this connection` +
        ' with another schema; the first one is kept',
    );

  // An earlier forFeature() may have compiled the base without these discriminators.
  const model =
    existing ?? (connection.model(name, schema, collection) as unknown as Model<unknown>);

  for (const d of discriminators)
    if (!model.discriminators?.[d.name]) model.discriminator(d.name, d.schema, d.value);

  return model;
}

/** The models a `forFeature()` call provides: each definition's and each discriminator's. */
export function featureTokens(models: ModelDefinition[], connection: string | undefined): Token[] {
  return models.flatMap((m) => [
    getModelToken(m.name, connection),
    ...(m.discriminators ?? []).map((d) => getModelToken(d.name, connection)),
  ]);
}

/**
 * One model provider per definition, on the connection named, and one per discriminator, from
 * its base model. A definition whose name is a discriminator of another one in the same call
 * is that discriminator.
 */
export function featureProviders(
  models: ModelDefinition[],
  connection: string | undefined,
): Provider[] {
  const discriminated = new Set(models.flatMap((m) => (m.discriminators ?? []).map((d) => d.name)));
  const providers: Provider[] = [];

  for (const definition of models) {
    const baseToken = getModelToken(definition.name, connection);

    if (!discriminated.has(definition.name))
      providers.push({
        provide: baseToken,
        useFactory: (conn: Connection) => compile(conn, definition),
        inject: [getConnectionToken(connection)],
      });

    for (const d of definition.discriminators ?? [])
      providers.push({
        provide: getModelToken(d.name, connection),
        useFactory: (base: Model<unknown>) => base.discriminators![d.name],
        inject: [baseToken],
      });
  }

  return providers;
}
