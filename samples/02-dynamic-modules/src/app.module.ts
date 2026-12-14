import { join } from 'node:path';
import { Module } from 'bunavel';
import { ConfigModule } from './config/config.module';
import { GreetingModule } from './greeting/greeting.module';

export const CONFIG_FOLDER = join(import.meta.dir, '..', 'config');

@Module({
  imports: [ConfigModule.forRoot({ folder: CONFIG_FOLDER }), GreetingModule],
})
export class AppModule {}
