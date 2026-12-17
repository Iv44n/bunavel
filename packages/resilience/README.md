# @bunavel/resilience

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

`@Retry`, `@Timeout`, `@CircuitBreaker`, `@Bulkhead` and `@Fallback` with presets, usable on routes, gateways, queue processors and any provider method, plus programmatic policies.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/resilience`.

## Example

```ts
import { Module } from 'bunavel';
import { Retry, ResilienceModule, Timeout, currentAttempt } from 'bunavel/resilience';

@Module({
  imports: [ResilienceModule.forRoot()],
})
export class AppModule {}

export class CarrierClient {
  private readonly base = 'https://carrier.example.com';

  @Retry() // 3 attempts in all, 200ms then 400ms apart, with jitter
  @Timeout('2s')
  async rates(currency: string) {
    const { signal } = currentAttempt(); // before any await
    return (await fetch(`${this.base}/rates/${currency}`, { signal })).json();
  }
}
```

## Documentation

- [/docs/reliability/resilience](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/reliability/resilience.mdx)

## License

MIT
