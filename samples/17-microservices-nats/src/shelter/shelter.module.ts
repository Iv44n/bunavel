import { Module } from 'bunavel';
import { ClientsModule } from 'bunavel/microservices';
import { catsClientOptions } from '../config/cats-transport';
import { CATS_SERVICE } from './shelter.constants';
import { ShelterController } from './shelter.controller';
import { ShelterService } from './shelter.service';

@Module({
  imports: [ClientsModule.registerAsync([{ name: CATS_SERVICE, useFactory: catsClientOptions }])],
  controllers: [ShelterController],
  providers: [ShelterService],
})
export class ShelterModule {}
