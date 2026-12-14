import { z } from 'zod';
import { orderStatuses } from '../../database/schema';

export const ShippingAddressDto = z.object({
  name: z.string().min(1).max(200),
  line1: z.string().min(1).max(200),
  line2: z.string().max(200).optional(),
  city: z.string().min(1).max(100),
  postalCode: z.string().min(1).max(20),
  country: z.string().regex(/^[A-Z]{2}$/, 'An ISO 3166-1 alpha-2 code, such as US'),
});

export const CheckoutDto = z.object({ shippingAddress: ShippingAddressDto });

export const ShipOrderDto = z.object({
  carrier: z.string().min(1).max(50),
  trackingNumber: z.string().min(1).max(100),
});

export const OrderStatus = z.enum(orderStatuses);

export const ListOrdersQuery = z.object({ status: OrderStatus.optional() });

export const OrderIdParams = z.object({ id: z.coerce.number().int().positive() });

export type ShippingAddress = z.output<typeof ShippingAddressDto>;
export type OrderStatus = z.output<typeof OrderStatus>;
