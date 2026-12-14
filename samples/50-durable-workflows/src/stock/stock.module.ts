import { Module } from 'bunavel';
import { StockService } from './stock.service';

@Module({ providers: [StockService], exports: [StockService] })
export class StockModule {}
