import { Module } from 'bunavel';
import { OwnersRepository } from './owners.repository';
import { OwnersResolver } from './owners.resolver';

@Module({
  providers: [OwnersRepository, OwnersResolver],
  exports: [OwnersRepository],
})
export class OwnersModule {}
