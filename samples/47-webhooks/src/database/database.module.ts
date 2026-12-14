import { Module } from 'bunavel';
import { SchemaService } from './schema.service';

@Module({ providers: [SchemaService] })
export class DatabaseModule {}
