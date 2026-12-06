import type { TrustProxy } from '../throttler.types';

export interface ClientIpOptions {
  trustProxy?: TrustProxy;
  /**
   * Group IPv6 clients by this prefix length. Default 64: one host usually holds a whole
   * /64, so per-address limits would be trivial to dodge. `false` keys by full address.
   */
  ipv6Subnet?: number | false;
}
