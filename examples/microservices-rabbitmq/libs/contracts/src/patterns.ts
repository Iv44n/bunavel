/** The message patterns the two apps exchange. Both import them from here, so they can't drift. */
export const Patterns = {
  /** orders → fulfillment, request/reply: what shipping costs and how long it takes. */
  quote: 'fulfillment.quote',
  /** orders → fulfillment, event: an order to pack and ship. */
  orderPlaced: 'order.placed',
  /** fulfillment → orders, events: how it went. */
  orderShipped: 'order.shipped',
  orderFailed: 'order.failed',
} as const;
