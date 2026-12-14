import { Module } from 'bunavel';
import { MembershipsService } from './memberships.service';

/** Import it in every module whose controllers use TenantGuard. */
@Module({ providers: [MembershipsService], exports: [MembershipsService] })
export class TenancyModule {}
