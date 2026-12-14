import { Module } from 'bunavel';
import { CatsController } from './cats.controller';

@Module({ controllers: [CatsController] })
export class CatsModule {}
