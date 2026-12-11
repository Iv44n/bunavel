import { plugin } from 'bun';
import { dirname } from 'node:path';

/**
 * Runs test files against graphql-js 16 instead of the dev dependency (17): `bun run
 * test:graphql16`. Bun's runtime onResolve skips bare package names, so this rewrites the
 * graphql 17 entry module as it loads into a re-export of the `graphql16` alias. Every
 * `graphql` import (bunavel's, the tests', graphql-ws') then gets the one graphql 16 copy, and
 * `instanceof` checks hold.
 */
const graphql16 = Bun.resolveSync('graphql16', import.meta.dir);

if (!(await import(graphql16)).version.startsWith('16.'))
  throw new Error(`graphql16 resolves to ${graphql16}, which is not graphql 16`);

// The entry of the graphql the code would otherwise load (with or without its dev build).
const graphqlDir = dirname(Bun.resolveSync('graphql', import.meta.dir));
const escaped = graphqlDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

plugin({
  name: 'graphql16',
  setup(build) {
    build.onLoad({ filter: new RegExp(`^${escaped}/(__dev__/)?index\\.m?js$`) }, () => ({
      contents: `export * from ${JSON.stringify(graphql16)};`,
      loader: 'js',
    }));
  },
});

// The swap took: what the code imports as `graphql` is 16 (the tests read the env too).
const { version } = await import('graphql');

if (!version.startsWith('16.'))
  throw new Error(`graphql16 preload: 'graphql' still loads graphql ${version}`);

process.env.BUNAVEL_TEST_GRAPHQL = '16';
