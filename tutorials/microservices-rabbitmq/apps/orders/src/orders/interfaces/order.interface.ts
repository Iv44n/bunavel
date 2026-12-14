import type { OrderItem, Quote } from '@app/contracts';

export type OrderStatus = 'placed' | 'shipped' | 'failed';

export interface Order {
  id: string;
  /** The signed-in user who placed it. */
  customerId: string;
  customerEmail: string;
  items: OrderItem[];
  quote: Quote;
  status: OrderStatus;
  trackingNumber: string | null;
  failureReason: string | null;
  createdAt: string;
}
