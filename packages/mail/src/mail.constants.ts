import { InjectionToken } from '@bunavel/core';
import { version } from '../package.json' with { type: 'json' };
import type { MailQueueLink } from './interfaces/mail-queue-link.interface';
import type { MailerOptions } from './interfaces/mailer-options.interface';

export const MAIL_OPTIONS = new InjectionToken<MailerOptions>('MAIL_OPTIONS');

/** @internal Token of the queue link the Mailer uses; provided by the queue module. */
export const MAIL_QUEUE = new InjectionToken<MailQueueLink>('MAIL_QUEUE');

/** @internal */
export const QUEUE = Symbol('bunavel:mail:queue');

/** Read from package.json; Bun inlines the value when bundling or compiling. */
export const USER_AGENT = `bunavel-mail/${version}`;
