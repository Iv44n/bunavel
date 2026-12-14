import { Module } from 'bunavel';
import { TypeOrmModule } from 'bunavel/typeorm';
import { CatsModule } from './cats/cats.module';
import { OwnersModule } from './owners/owners.module';

@Module({
  imports: [
    // The factory runs at boot, so DATABASE_URL is read when the app starts.
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        type: 'postgres' as const,
        url: process.env.DATABASE_URL ?? 'postgres://bunavel:bunavel@localhost:5432/bunavel',
        autoLoadEntities: true,
        // Creates the tables from the entities at boot. Use migrations in production.
        synchronize: true,
      }),
    }),
    OwnersModule,
    CatsModule,
  ],
})
export class AppModule {}
