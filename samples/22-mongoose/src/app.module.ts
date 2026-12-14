import { Module } from 'bunavel';
import { MongooseModule } from 'bunavel/mongoose';
import { CatsModule } from './cats/cats.module';
import { OwnersModule } from './owners/owners.module';

@Module({
  imports: [
    // The factory runs at boot, so MONGO_URL is read when the app starts. Transactions need a
    // replica set; a single-node one is enough in development.
    MongooseModule.forRootAsync({
      useFactory: () => ({
        uri: process.env.MONGO_URL ?? 'mongodb://localhost:27017/bunavel?replicaSet=rs0',
        serverSelectionTimeoutMS: 5000,
      }),
    }),
    OwnersModule,
    CatsModule,
  ],
})
export class AppModule {}
