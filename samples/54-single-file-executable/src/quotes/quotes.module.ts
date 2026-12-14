import { Module } from 'bunavel';
import { QuotesController } from './quotes.controller';
import { QuotesService } from './quotes.service';

@Module({ controllers: [QuotesController], providers: [QuotesService] })
export class QuotesModule {}
