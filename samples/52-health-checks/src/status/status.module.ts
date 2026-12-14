import { Module } from 'bunavel';
import { StatusController } from './status.controller';

@Module({ controllers: [StatusController] })
export class StatusModule {}
