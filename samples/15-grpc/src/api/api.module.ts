import { Module } from 'bunavel';
import { ClientsModule } from 'bunavel/microservices';
import { heroClientOptions } from '../config/hero-transport';
import { HERO_SERVICE } from './api.constants';
import { HeroesApiController } from './heroes-api.controller';
import { HeroesClientService } from './heroes-client.service';

@Module({
  imports: [ClientsModule.registerAsync([{ name: HERO_SERVICE, useFactory: heroClientOptions }])],
  controllers: [HeroesApiController],
  providers: [HeroesClientService],
})
export class ApiModule {}
