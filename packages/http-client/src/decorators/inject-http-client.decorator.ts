import { inject } from '@bunavel/core';
import type { HttpClient } from '../http-client';
import { HttpClients } from '../http-clients';

/**
 * Injects an HttpClientModule client on a field: the named one, or the default client.
 *
 *   class Billing {
 *     @InjectHttpClient('stripe') private readonly stripe!: HttpClient;
 *     @InjectHttpClient() private readonly http!: HttpClient;
 *   }
 *
 * `inject(HttpClients).get('stripe')` does the same in a field initializer or constructor.
 * An unknown name fails when the class is built, naming the clients there are.
 */
export function InjectHttpClient(name?: string) {
  return function <This>(_value: undefined, ctx: ClassFieldDecoratorContext<This, HttpClient>) {
    if (ctx.static)
      throw new TypeError(`@InjectHttpClient() can't be used on static field ${String(ctx.name)}`);

    return (): HttpClient => inject(HttpClients).get(name);
  };
}
