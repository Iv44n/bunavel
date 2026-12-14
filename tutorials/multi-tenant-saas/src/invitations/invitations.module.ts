import { Module } from 'bunavel';
import { AuditModule } from '../audit/audit.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import { InvitationMailer } from './invitation.mailer';
import { AcceptInvitationController, InvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';

@Module({
  imports: [TenancyModule, AuditModule],
  controllers: [InvitationsController, AcceptInvitationController],
  providers: [InvitationsService, InvitationMailer],
})
export class InvitationsModule {}
