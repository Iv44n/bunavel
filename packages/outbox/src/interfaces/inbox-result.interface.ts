/** `{ duplicate: true }` when the consumer had already processed the id; else the work's result. */
export type InboxResult<T> = { duplicate: true } | { duplicate: false; result: T };
