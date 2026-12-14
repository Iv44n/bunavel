export interface Order {
  id: string;
  email: string;
  item: string;
  total: number;
}

/** How the receipt went out: queued for a worker, or sent during the request. */
export type ReceiptStatus =
  | { queued: true; jobId: string | undefined; idempotencyKey: string }
  | { queued: false; id: string | undefined; idempotencyKey: string };
