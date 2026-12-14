export interface OrdersOptions {
  /** Send receipts through the mail queue (MailModule `queue`) instead of during the request. */
  queued: boolean;
}
