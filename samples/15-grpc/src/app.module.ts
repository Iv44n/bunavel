import { Module } from 'bunavel';
import { ApiModule } from './api/api.module';

/** The HTTP app. The gRPC hero service is a separate app: see `service.ts`. */
@Module({ imports: [ApiModule] })
export class AppModule {}
