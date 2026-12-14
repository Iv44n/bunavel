/** The workflow's input: an order row as the API stored it. */
export interface Order {
  id: number;
  item: string;
  quantity: number;
  /** In cents. */
  amount: number;
  /** A test card: `ok`, `flaky` (the first charge attempt fails) or `declined`. */
  card: string;
}

/** The workflow's output. */
export interface Receipt {
  orderId: number;
  chargeId: string;
  trackingNumber: string;
}
