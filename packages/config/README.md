# @bunavel/config

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

Typed configuration for bunavel, validated at boot with any Standard Schema library (Zod, Valibot, ArkType) and injected as frozen, typed config objects.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/config`.

## Example

```ts
import { z } from 'zod';
import { Module } from 'bunavel';
import { ConfigModule, defineConfig } from 'bunavel/config';

const EnvSchema = z.object({
  PORT: z.coerce.number().int().default(3000),
  API_KEY: z.string().min(10),
});

export class AppConfig extends defineConfig(EnvSchema) {}

@Module({
  imports: [ConfigModule.forRoot({ load: [AppConfig] })],
})
export class AppModule {}
```

## Documentation

- [/docs/application/configuration](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/application/configuration.mdx)

## License

MIT
