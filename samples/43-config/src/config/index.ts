import type { ConfigClass } from 'bunavel/config';
import { AppConfig } from './app.config';
import { DbConfig } from './db.config';
import { MailConfig } from './mail.config';

export { AppConfig, DbConfig, MailConfig };

/** Every config class, validated together at boot. */
export const configClasses: ConfigClass[] = [AppConfig, DbConfig, MailConfig];
