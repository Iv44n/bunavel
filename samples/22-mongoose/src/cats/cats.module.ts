import { Module } from 'bunavel';
import { MongooseModule } from 'bunavel/mongoose';
import { OwnersModule } from '../owners/owners.module';
import { Cat, CatSchema } from './cat.schema';
import { CatsController } from './cats.controller';
import { CatsService } from './cats.service';

@Module({
  imports: [MongooseModule.forFeature([{ name: Cat.name, schema: CatSchema }]), OwnersModule],
  controllers: [CatsController],
  providers: [CatsService],
})
export class CatsModule {}
