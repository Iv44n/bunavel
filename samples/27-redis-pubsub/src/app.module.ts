import { Module } from 'bunavel';
import { RedisModule } from 'bunavel/redis';
import { ActivityModule } from './activity/activity.module';
import { CatsModule } from './cats/cats.module';

@Module({
  imports: [
    // The factory runs at boot, so REDIS_URL is read when the app starts.
    RedisModule.forRootAsync({
      useFactory: () => ({ url: process.env.REDIS_URL ?? 'redis://localhost:6379' }),
    }),
    CatsModule,
    ActivityModule,
  ],
})
export class AppModule {}
