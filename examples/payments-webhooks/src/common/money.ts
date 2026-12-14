/** The store's one currency. Amounts are integer minor units of it (cents). */
export const CURRENCY = 'USD';

/** Orders under this subtotal pay the flat shipping fee. */
export const FREE_SHIPPING_FROM_CENTS = 5000;
export const SHIPPING_FEE_CENTS = 499;

export function shippingFor(subtotalCents: number): number {
  return subtotalCents >= FREE_SHIPPING_FROM_CENTS ? 0 : SHIPPING_FEE_CENTS;
}

/** Sums integer amounts, refusing anything that isn't a safe integer. */
export function sumCents(amounts: number[]): number {
  let total = 0;

  for (const amount of amounts) {
    if (!Number.isSafeInteger(amount)) throw new TypeError(`Not an amount in cents: ${amount}`);

    total += amount;
  }

  return total;
}
