import { Module } from 'bunavel';
import { CatPolicy } from './cat.policy';
import { CatsController } from './cats.controller';
import { CatsService } from './cats.service';

@Module({
  providers: [CatsService, CatPolicy],
  controllers: [CatsController],
})
export class CatsModule {}
