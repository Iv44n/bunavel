import { Module } from 'bunavel';
import { ShelterModule } from './shelter/shelter.module';

/** The HTTP app. The cats service is a separate app: see `service.ts`. */
@Module({ imports: [ShelterModule] })
export class AppModule {}
