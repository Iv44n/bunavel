# @bunavel/i18n

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

Translations for bunavel: JSON or YAML catalogs (watched in dev) or in-memory ones, the language resolved per request, message, job or WebSocket message, ICU-style plural, select, number and date messages, fallback chains, type-safe keys from a generated `.d.ts`, and translated validation messages.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/i18n`.

## Example

```ts
import { Module } from 'bunavel';
import { AcceptLanguageResolver, FileLoader, I18nModule, QueryResolver } from 'bunavel/i18n';

@Module({
  imports: [
    I18nModule.forRoot({
      fallbackLanguage: 'en',
      loader: new FileLoader({ path: 'locales' }),
      resolvers: [new QueryResolver(['lang']), new AcceptLanguageResolver()],
    }),
  ],
})
export class AppModule {}
```

## Documentation

- [/docs/application/internationalization](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/application/internationalization.mdx)

## License

MIT
