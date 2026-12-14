import { ConfigValidationError, loadConfig } from 'bunavel/config';
import { configClasses } from './config';

/*
 * Validates the environment without starting the app, for a deploy step or CI:
 * `bun src/check-config.ts`. Prints each config class's keys (never the values) and exits with 1
 * when any class is invalid.
 */
let failed = false;

for (const cls of configClasses) {
  try {
    const config = await loadConfig(cls, Bun.env);

    console.log(`${cls.name}: ok (${Object.keys(config).join(', ')})`);
  } catch (error) {
    if (!(error instanceof ConfigValidationError)) throw error;

    failed = true;
    console.error(error.message);
  }
}

process.exit(failed ? 1 : 0);
