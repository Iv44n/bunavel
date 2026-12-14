import { Module } from 'bunavel';
import { QueueModule } from 'bunavel/queue';
import { EmailsConsumer } from './emails.consumer';
import { EmailsController } from './emails.controller';
import { EmailsQueue } from './emails.queue';
import { EmailsService } from './emails.service';
import { MailerService } from './mailer.service';

@Module({
  imports: [QueueModule.registerQueue(EmailsQueue)],
  controllers: [EmailsController],
  providers: [MailerService, EmailsService, EmailsConsumer],
  exports: [MailerService],
})
export class EmailsModule {}
