import { InjectionToken } from 'bunavel';
import type { OrdersOptions } from './interfaces/orders-options.interface';

export const ORDERS_OPTIONS = new InjectionToken<OrdersOptions>('OrdersOptions');
