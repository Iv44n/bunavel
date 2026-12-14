import { Module } from 'bunavel';
import { OwnersModule } from '../owners/owners.module';
import { CatsResolver } from './cats.resolver';
import { CatsService } from './cats.service';

@Module({
  imports: [OwnersModule],
  providers: [CatsService, CatsResolver],
  exports: [CatsService],
})
export class CatsModule {}
