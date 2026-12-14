import { join } from 'node:path';
import { Injectable, inject, type OnModuleInit } from 'bunavel';
import { CONFIG_OPTIONS } from './interfaces/config-options.interface';

type ConfigValues = Record<string, string | number | boolean>;

@Injectable()
export class ConfigService implements OnModuleInit {
  private readonly options = inject(CONFIG_OPTIONS);
  private values: ConfigValues = {};

  readonly environment = this.options.environment ?? process.env.NODE_ENV ?? 'development';

  // Runs once at boot, before any request is served.
  async onModuleInit() {
    const file = Bun.file(join(this.options.folder, `${this.environment}.json`));

    if (!(await file.exists())) {
      throw new Error(`No config file for "${this.environment}" in ${this.options.folder}`);
    }

    this.values = (await file.json()) as ConfigValues;
  }

  get<T extends string | number | boolean = string>(key: string): T | undefined {
    return this.values[key] as T | undefined;
  }

  getOrThrow<T extends string | number | boolean = string>(key: string): T {
    const value = this.get<T>(key);

    if (value === undefined) throw new Error(`Missing config key "${key}"`);

    return value;
  }
}
