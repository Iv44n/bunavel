import { Module } from 'bunavel';
import { OwnersModule } from '../owners/owners.module';
import { CatsController } from './cats.controller';
import { CatsRepository } from './cats.repository';
import { CatsService } from './cats.service';

@Module({
  imports: [OwnersModule],
  controllers: [CatsController],
  providers: [CatsRepository, CatsService],
})
export class CatsModule {}
