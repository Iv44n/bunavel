# @bunavel/cli

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

The bunavel command line: `new`, `generate`, `start`, `build` and `info`, with monorepos of apps and libraries and a typed `bunavel.config.ts`.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports its config helpers as `bunavel/cli` and carries the `bunavel` bin, so `bunx bunavel new my-app` needs no prior install.

## Example

```ts
import { defineConfig } from 'bunavel/cli';

export default defineConfig({
  sourceRoot: 'src',
  entryFile: 'main',
});
```

## Documentation

- [/docs/cli/overview](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/cli/overview.mdx)
- [/docs/cli/usage](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/cli/usage.mdx)
- [/docs/cli/workspaces](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/cli/workspaces.mdx)

## License

MIT
