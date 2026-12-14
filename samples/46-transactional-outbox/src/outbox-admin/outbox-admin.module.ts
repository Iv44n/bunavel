import { Module } from 'bunavel';
import { OutboxAdminController } from './outbox-admin.controller';

@Module({ controllers: [OutboxAdminController] })
export class OutboxAdminModule {}
