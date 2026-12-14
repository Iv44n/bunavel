import { Module } from 'bunavel';
import { MailerService } from './mailer.service';

@Module({ providers: [MailerService], exports: [MailerService] })
export class MailModule {}
