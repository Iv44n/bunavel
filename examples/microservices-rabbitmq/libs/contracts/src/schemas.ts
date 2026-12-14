import { z } from 'zod';

export const OrderItem = z.object({
  sku: z.string().trim().min(1).max(64),
  quantity: z.int().min(1).max(100),
});

export const PlaceOrder = z.object({
  customerEmail: z.email(),
  items: z.array(OrderItem).min(1).max(50),
});

export const QuoteRequest = z.object({ items: z.array(OrderItem).min(1) });

export const Quote = z.object({ shippingCents: z.int(), etaDays: z.int() });

export const OrderPlaced = z.object({
  orderId: z.uuid(),
  customerEmail: z.email(),
  items: z.array(OrderItem).min(1),
});

export const OrderShipped = z.object({ orderId: z.uuid(), trackingNumber: z.string() });

export const OrderFailed = z.object({ orderId: z.uuid(), reason: z.string() });

export type OrderItem = z.output<typeof OrderItem>;
export type PlaceOrder = z.output<typeof PlaceOrder>;
export type QuoteRequest = z.output<typeof QuoteRequest>;
export type Quote = z.output<typeof Quote>;
export type OrderPlaced = z.output<typeof OrderPlaced>;
export type OrderShipped = z.output<typeof OrderShipped>;
export type OrderFailed = z.output<typeof OrderFailed>;
