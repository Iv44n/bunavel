import { Module } from 'bunavel';
import { CatsController } from './cats.controller';
import { CatsRepository } from './cats.repository';
import { CatsService } from './cats.service';

@Module({
  controllers: [CatsController],
  providers: [CatsRepository, CatsService],
})
export class CatsModule {}
