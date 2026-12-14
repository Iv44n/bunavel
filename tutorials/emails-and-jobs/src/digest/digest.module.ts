import { Module } from 'bunavel';
import { QueueModule } from 'bunavel/queue';
import { UsersModule } from '../users/users.module';
import { DigestConsumer } from './digest.consumer';
import { DigestQueue, digestJobOptions } from './digest.queue';
import { DigestScheduler } from './digest.scheduler';
import { DigestService } from './digest.service';

@Module({
  imports: [
    UsersModule,
    QueueModule.registerQueue({ ...DigestQueue, defaultJobOptions: digestJobOptions }),
  ],
  providers: [DigestService, DigestScheduler, DigestConsumer],
  exports: [DigestScheduler],
})
export class DigestModule {}
