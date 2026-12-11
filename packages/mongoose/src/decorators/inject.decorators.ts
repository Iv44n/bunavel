import { inject, type Token } from '@bunavel/core';
import { getConnectionToken, getModelToken, getTransactionHostToken } from '../mongoose.constants';

/** A field decorator that sets the field to `token`'s provider when DI builds the class. */
function injectField(what: string, token: () => Token<unknown>) {
  return function <This, V>(_value: undefined, ctx: ClassFieldDecoratorContext<This, V>) {
    if (ctx.static)
      throw new TypeError(`@${what}() can't be used on static field ${String(ctx.name)}`);

    return (): V => inject(token()) as V;
  };
}

/**
 * The model registered with `MongooseModule.forFeature([{ name, schema }])`, on a field:
 *
 *   @InjectModel(Cat.name) private readonly cats!: Model<Cat>;
 */
export function InjectModel(model: string, connectionName?: string) {
  return injectField('InjectModel', () => getModelToken(model, connectionName));
}

/** A connection, on a field: `@InjectConnection('logs') logs!: Connection`. */
export function InjectConnection(connectionName?: string) {
  return injectField('InjectConnection', () => getConnectionToken(connectionName));
}

/** A connection's `MongooseTransactionHost`, on a field. */
export function InjectTransactionHost(connectionName?: string) {
  return injectField('InjectTransactionHost', () => getTransactionHostToken(connectionName));
}
