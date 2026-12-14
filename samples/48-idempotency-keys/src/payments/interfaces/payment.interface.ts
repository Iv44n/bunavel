export interface Refund {
  id: string;
  amount: number;
}

export interface Payment {
  id: string;
  customer: string;
  amount: number;
  currency: 'EUR' | 'USD';
  refunded: number;
  refunds: Refund[];
}
