import { Module } from 'bunavel';
import { InfoController } from './info/info.controller';
import { QuotesModule } from './quotes/quotes.module';

@Module({ imports: [QuotesModule], controllers: [InfoController] })
export class AppModule {}
