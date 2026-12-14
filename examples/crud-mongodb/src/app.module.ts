import { Module, type Application } from 'bunavel';
import { ConfigModule } from 'bunavel/config';
import { HealthModule, mongooseCheck } from 'bunavel/health';
import { MongooseModule } from 'bunavel/mongoose';
import { OpenApiModule } from 'bunavel/openapi';
import { MongoErrors } from './common/mongo-errors';
import { AppConfig } from './config/app.config';
import { ProductsModule } from './products/products.module';

@Module({
  imports: [
    ConfigModule.forRoot({ load: [AppConfig] }),
    MongooseModule.forRootAsync({
      inject: [AppConfig],
      // Fail fast at boot when MongoDB is unreachable, instead of after 30 s.
      useFactory: (config: AppConfig) => ({
        uri: config.MONGO_URL,
        serverSelectionTimeoutMS: 5000,
      }),
    }),
    ProductsModule,
    // GET /health/live and GET /health/ready (503 while MongoDB doesn't answer a ping).
    HealthModule.forRoot({ checks: [mongooseCheck({ name: 'mongodb' })] }),
  ],
  providers: [MongoErrors],
})
export class AppModule {}

/** App-wide setup shared by main.ts and the tests. */
export function configureApp(app: Application): Application {
  OpenApiModule.setup(app, {
    info: { title: 'Catalog API', version: '1.0.0', description: 'A product catalog on MongoDB' },
  });

  return app;
}
