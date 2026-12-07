#!/usr/bin/env -S bun --no-env-file
// `bunx bunavel new app`: the umbrella package carries the CLI, so one install gives both.
// --no-env-file: `bunavel start` hands .env loading to the app's own process, so that
// `--env-file` replaces .env instead of being overridden by what the CLI loaded.
// `@bunavel/cli/main` loads only the command that runs (Tab completion stays fast).
import { runBin } from '@bunavel/cli/main';
import pkg from '../package.json' with { type: 'json' };

await runBin(process.argv.slice(2), { bunavelVersion: pkg.version });
