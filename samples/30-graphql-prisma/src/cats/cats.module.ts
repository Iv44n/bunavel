import { Module } from 'bunavel';
import { OwnersModule } from '../owners/owners.module';
import { CatsResolver } from './cats.resolver';
import { CatsService } from './cats.service';
import { OwnerCatsResolver } from './owner-cats.resolver';

@Module({
  imports: [OwnersModule],
  providers: [CatsService, CatsResolver, OwnerCatsResolver],
})
export class CatsModule {}
