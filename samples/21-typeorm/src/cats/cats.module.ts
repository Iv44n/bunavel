import { Module } from 'bunavel';
import { TypeOrmModule } from 'bunavel/typeorm';
import { OwnersModule } from '../owners/owners.module';
import { Cat } from './cat.entity';
import { CatsController } from './cats.controller';
import { CatsService } from './cats.service';

@Module({
  imports: [TypeOrmModule.forFeature([Cat]), OwnersModule],
  controllers: [CatsController],
  providers: [CatsService],
})
export class CatsModule {}
