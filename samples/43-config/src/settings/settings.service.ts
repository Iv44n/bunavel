import { Injectable, inject } from 'bunavel';
import { AppConfig, DbConfig, MailConfig } from '../config';
import type { PublicSettings } from './interfaces/settings.interface';

@Injectable()
export class SettingsService {
  // Each config class is injected on its own, typed from its schema.
  private readonly app = inject(AppConfig);
  private readonly db = inject(DbConfig);
  private readonly mail = inject(MailConfig);

  isEnabled(feature: string): boolean {
    return this.app.FEATURES.includes(feature);
  }

  /** Leaves out the API key and the database password. */
  publicSettings(): PublicSettings {
    const url = new URL(this.db.url);

    return {
      app: { name: this.app.APP_NAME, env: this.app.NODE_ENV, features: [...this.app.FEATURES] },
      db: { host: url.host, database: url.pathname.slice(1), poolMax: this.db.poolMax },
      mail: { from: this.mail.from, sandbox: this.mail.sandbox },
    };
  }
}
