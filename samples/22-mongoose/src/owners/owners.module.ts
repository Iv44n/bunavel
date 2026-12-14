import { Module } from 'bunavel';
import { MongooseModule } from 'bunavel/mongoose';
import { Owner, OwnerSchema } from './owner.schema';
import { OwnersController } from './owners.controller';
import { OwnersService } from './owners.service';

@Module({
  imports: [MongooseModule.forFeature([{ name: Owner.name, schema: OwnerSchema }])],
  controllers: [OwnersController],
  providers: [OwnersService],
  exports: [OwnersService],
})
export class OwnersModule {}
