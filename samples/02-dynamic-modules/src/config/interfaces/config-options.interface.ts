import { InjectionToken } from 'bunavel';

export interface ConfigOptions {
  /** Folder holding one `<environment>.json` file per environment. */
  folder: string;
  /** Which file to load. Defaults to `NODE_ENV`, else `development`. */
  environment?: string;
}

export const CONFIG_OPTIONS = new InjectionToken<ConfigOptions>('CONFIG_OPTIONS');
