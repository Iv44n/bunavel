export type OrderStatus = 'placed' | 'shipping';

export interface Order {
  id: string;
  email: string;
  item: string;
  quantity: number;
  status: OrderStatus;
}

/** The payload of an `order.placed` outbox message. */
export interface OrderPlaced {
  orderId: string;
  item: string;
  quantity: number;
}

/** The payload of a `receipt.requested` outbox message. */
export interface ReceiptRequested {
  orderId: string;
  email: string;
}
