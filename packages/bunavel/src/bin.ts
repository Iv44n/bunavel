#!/usr/bin/env -S bun --no-env-file
// `bunx bunavel new app`: the umbrella package carries the CLI, so one install gives both.
// --no-env-file: `bunavel start` hands .env loading to the app's own process, so that
// `--env-file` replaces .env instead of being overridden by what the CLI loaded.
import { main } from '@bunavel/cli';
import pkg from '../package.json' with { type: 'json' };

process.exitCode = await main(process.argv.slice(2), process.cwd(), {
  bunavelVersion: pkg.version,
});
