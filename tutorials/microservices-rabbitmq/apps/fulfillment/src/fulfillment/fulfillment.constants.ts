import { positiveInt } from '@app/contracts';

/** The client for the orders API's event queue is registered and injected under this name. */
export const ORDER_EVENTS = 'ORDER_EVENTS';

/**
 * ms to wait before putting a message back for another try (`RETRY_DELAY_MS`, read when
 * needed). The message holds a prefetch slot meanwhile; for long delays, use a retry queue
 * with a message TTL instead.
 */
export const retryDelayMs = () => positiveInt('RETRY_DELAY_MS', process.env.RETRY_DELAY_MS, 1000);
