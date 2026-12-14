import { Module } from 'bunavel';
import { ProfileController } from './profile.controller';

@Module({ controllers: [ProfileController] })
export class ProfileModule {}
