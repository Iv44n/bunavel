import { Module } from 'bunavel';
import { CartController } from './cart.controller';

@Module({ controllers: [CartController] })
export class CartModule {}
