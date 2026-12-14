export type OrderStatus = 'placed' | 'paid' | 'shipped';

export interface Order {
  id: string;
  partnerId: string;
  item: string;
  status: OrderStatus;
  paymentId: string | null;
}

/** A row as the database returns it. */
export interface OrderRow {
  id: string;
  partner_id: string;
  item: string;
  status: OrderStatus;
  payment_id: string | null;
}

export const toOrder = (row: OrderRow): Order => ({
  id: row.id,
  partnerId: row.partner_id,
  item: row.item,
  status: row.status,
  paymentId: row.payment_id,
});
