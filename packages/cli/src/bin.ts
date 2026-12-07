#!/usr/bin/env -S bun --no-env-file
// --no-env-file: see packages/bunavel/src/bin.ts.
import { runBin } from './cli';

await runBin(process.argv.slice(2));
