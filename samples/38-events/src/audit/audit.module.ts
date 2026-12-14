import { Module } from 'bunavel';
import { AuditController } from './audit.controller';
import { AuditListener } from './audit.listener';

@Module({
  controllers: [AuditController],
  providers: [AuditListener],
})
export class AuditModule {}
