# @bunavel/client

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

A typed `fetch` client for a bunavel app's own routes. Paths, params, query, body and results are
inferred from the controllers through a small route map that `bunavel routes` writes.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/client`, and the map writer as `bunavel/client/generate`.

## Example

```sh
bunavel routes          # writes src/api.routes.ts
```

```ts
import { createClient } from 'bunavel/client';
import type { ApiRoutes } from './api.routes';

const api = createClient<ApiRoutes>('http://localhost:3000');

const user = await api.get('/users/:id', { params: { id: 7 } });
```

See the [typed client docs](../../docs/content/docs/http/typed-client.mdx).
