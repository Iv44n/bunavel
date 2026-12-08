export { MongooseModule } from './mongoose.module';
export {
  DEFAULT_CONNECTION,
  getConnectionToken,
  getModelToken,
  getTransactionHostToken,
  getConnectionManagerToken,
} from './mongoose.constants';
export { MongooseTransactionHost } from './mongoose-transaction-host';
export { MongooseConnectionManager } from './mongoose-connection-manager';
export {
  InjectModel,
  InjectConnection,
  InjectTransactionHost,
} from './decorators/inject.decorators';
export { Transactional } from './decorators/transactional.decorator';
export { Schema, Prop } from './decorators/schema.decorators';
export { SchemaFactory } from './schema/schema.factory';
export { TransactionFinishedError, TransactionsUnsupportedError } from './errors';
export type {
  MongooseModuleOptions,
  MongooseFactoryOptions,
  MongooseModuleAsyncOptions,
  MongooseOptionsFactory,
  ModelDefinition,
  DiscriminatorOptions,
  TransactionOptions,
  TransactionalOptions,
  MongoTransactionOptions,
  Propagation,
} from './interfaces';
