import type { OrderStatus, ShippingAddress } from '../dto/order.dto';

export interface OrderItem {
  productId: number;
  name: string;
  unitPriceCents: number;
  quantity: number;
}

export interface Order {
  id: number;
  userId: number;
  status: OrderStatus;
  subtotalCents: number;
  shippingCents: number;
  totalCents: number;
  currency: string;
  shippingAddress: ShippingAddress;
  carrier: string | null;
  trackingNumber: string | null;
  createdAt: Date;
  paidAt: Date | null;
  shippedAt: Date | null;
  cancelledAt: Date | null;
  items: OrderItem[];
}

/** A cart line joined with its product, read under a row lock at checkout. */
export interface LockedLine {
  productId: number;
  name: string;
  priceCents: number;
  stock: number;
  active: boolean;
  quantity: number;
}
