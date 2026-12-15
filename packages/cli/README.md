# @bunavel/cli

The bunavel command line: `new`, `generate`, `start`, `build` and `info`, with monorepos of apps and libraries and a typed `bunavel.config.ts`.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports its config helpers as `bunavel/cli` and carries the `bunavel` bin, so `bunx bunavel new my-app` needs no prior install. To install the package on its own (for its programmatic API; the `bunavel` command comes with `bunavel`): `bun add @bunavel/cli`.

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
