import { Module } from 'bunavel';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';

// No ConfigModule import here: it is global, so the config classes are injectable anywhere.
@Module({
  controllers: [SettingsController],
  providers: [SettingsService],
})
export class SettingsModule {}
