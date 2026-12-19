import { HttpClient } from './http-client';
import { DEFAULT_CLIENT } from './http-client.constants';
import type { HttpClientModuleOptions } from './interfaces/http-client-module-options.interface';
import { mergeClientOptions } from './utils/merge-client-options';

/**
 * Every client HttpClientModule made, by name: `'default'` and the named `clients`. Built
 * once with the module's options, so a bad option fails at boot.
 *
 *   const stripe = inject(HttpClients).get('stripe');
 */
export class HttpClients {
  private readonly clients = new Map<string, HttpClient>();

  constructor(options: HttpClientModuleOptions = {}) {
    if (typeof options !== 'object' || options === null)
      throw new TypeError('HttpClientModule: options must be an object');

    const { clients = {}, ...defaults } = options;

    this.clients.set(DEFAULT_CLIENT, new HttpClient(defaults, DEFAULT_CLIENT));

    for (const [name, own] of Object.entries(clients)) {
      if (name === DEFAULT_CLIENT)
        throw new TypeError(
          `HttpClientModule: '${DEFAULT_CLIENT}' names the default client; set its options at the top level`,
        );

      this.clients.set(name, new HttpClient(mergeClientOptions(defaults, own), name));
    }
  }

  /** The client called `name` (default: the default client). Throws for an unknown name. */
  get(name: string = DEFAULT_CLIENT): HttpClient {
    const client = this.clients.get(name);

    if (client) return client;

    throw new Error(
      `HttpClientModule has no client '${name}'; it has ${[...this.clients.keys()].map((n) => `'${n}'`).join(', ')}`,
    );
  }

  has(name: string): boolean {
    return this.clients.has(name);
  }

  /** The client names, `'default'` first. */
  get names(): string[] {
    return [...this.clients.keys()];
  }
}
