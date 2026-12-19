# @bunavel/http-client

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

Outbound HTTP on the native `fetch`: `HttpClientModule` with a default client and named ones,
`@InjectHttpClient`, timeouts per attempt, retries with backoff that honor `Retry-After`, interceptors,
typed errors, Standard Schema response validation, cancellation with the current call, and W3C trace
context when telemetry is on.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/http-client`, and the test helpers as `bunavel/http-client/testing`.

## Example

```ts
import { Injectable, Module } from 'bunavel';
import { HttpClient, HttpClientModule, InjectHttpClient } from 'bunavel/http-client';

@Injectable()
class Billing {
  @InjectHttpClient('stripe') private readonly stripe!: HttpClient;

  async customer(id: string) {
    const { data } = await this.stripe.get<{ id: string; email: string }>(`/customers/${id}`);

    return data;
  }
}

@Module({
  imports: [
    HttpClientModule.forRoot({
      timeout: '10s',
      clients: {
        stripe: {
          baseUrl: 'https://api.stripe.com/v1',
          headers: { authorization: `Bearer ${process.env.STRIPE_KEY}` },
          retry: 3,
        },
      },
    }),
  ],
  providers: [Billing],
})
export class AppModule {}
```

See the [HTTP client docs](../../docs/content/docs/application/http-client.mdx).
