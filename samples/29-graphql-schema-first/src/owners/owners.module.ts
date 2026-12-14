import { Module } from 'bunavel';
import { OwnersResolver } from './owners.resolver';
import { OwnersService } from './owners.service';

@Module({
  providers: [OwnersService, OwnersResolver],
  exports: [OwnersService],
})
export class OwnersModule {}
