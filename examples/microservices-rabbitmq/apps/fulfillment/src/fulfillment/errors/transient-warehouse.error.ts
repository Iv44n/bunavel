/** A failure worth trying again: a timeout, a dropped connection. Anything else is permanent. */
export class TransientWarehouseError extends Error {}
