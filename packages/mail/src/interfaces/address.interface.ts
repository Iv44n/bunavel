/** An address with an optional display name. */
export interface Address {
  readonly name?: string;
  readonly address: string;
}

/** An address that failed to parse: what's wrong with it. */
export interface AddressIssue {
  readonly issue: string;
}
