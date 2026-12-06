#!/usr/bin/env -S bun --no-env-file
// --no-env-file: see packages/bunavel/src/bin.ts.
import { main } from './cli';

process.exitCode = await main(process.argv.slice(2));
