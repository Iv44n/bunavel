import { Module } from 'bunavel';
import { ShippingHandler } from './shipping.handler';

@Module({ providers: [ShippingHandler] })
export class ShippingModule {}
