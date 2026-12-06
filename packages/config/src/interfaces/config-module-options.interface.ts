import type { Env, IssueFormatter } from '../config.types';
import type { ConfigClass } from './config-class.interface';

export interface ConfigModuleOptions {
  /** Config classes to validate at boot and make injectable. */
  load: ConfigClass[];
  /** Source variables. Default `process.env` (Bun loads .env files automatically). */
  env?: Env;
  /** Default true: config is injectable in every module without importing. */
  global?: boolean;
  /** Customize (e.g. redact) each issue line in the boot error. */
  formatIssue?: IssueFormatter;
}
