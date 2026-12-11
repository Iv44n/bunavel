import { cidrs, formatIp, inCidr, parseIp, type Cidr, type IpBytes } from './ip';

/** Blocked whatever the options say: cloud metadata services and addresses with no use as a destination. */
const ALWAYS = cidrs([
  '169.254.169.254/32', // AWS, GCP, Azure, OpenStack metadata
  '169.254.170.2/32', // AWS ECS task metadata
  '100.100.100.200/32', // Alibaba Cloud metadata
  'fd00:ec2::254/128', // AWS metadata over IPv6
  'fd20:ce::254/128', // GCP metadata over IPv6
  '168.63.129.16/32', // Azure WireServer (and its DNS, health probes)
  '0.0.0.0/8', // "this network"; 0.0.0.0 reaches localhost on many stacks
  '224.0.0.0/4', // multicast
  '240.0.0.0/4', // reserved, and broadcast
  '::/128', // unspecified
  'ff00::/8', // multicast
]);

/** Not on the public internet. Allowed only with `allowPrivateNetworks` or `allowedAddresses`. */
const NON_PUBLIC = cidrs([
  '10.0.0.0/8',
  '100.64.0.0/10', // carrier-grade NAT
  '127.0.0.0/8',
  '169.254.0.0/16', // link-local
  '172.16.0.0/12',
  '192.0.0.0/24', // IETF protocol assignments
  '192.0.2.0/24', // documentation
  '192.88.99.0/24', // 6to4 relay anycast
  '192.168.0.0/16',
  '198.18.0.0/15', // benchmarking
  '198.51.100.0/24',
  '203.0.113.0/24',
  '::1/128',
  '100::/64', // discard
  '64:ff9b:1::/48', // local-use NAT64: the IPv4 address sits anywhere in it, so it isn't decoded
  '2001::/32', // Teredo (hides an IPv4 address)
  '2001:db8::/32', // documentation
  '3fff::/20', // documentation (RFC 9637)
  'fc00::/7', // unique local (fd00::/8 included)
  'fe80::/10', // link-local
  'fec0::/10', // site-local (deprecated)
]);

const GLOBAL_V6 = cidrs(['2000::/3'])[0]!;
const MAPPED = cidrs(['::ffff:0:0/96'])[0]!;
const COMPAT = cidrs(['::/96'])[0]!;
const NAT64 = cidrs(['64:ff9b::/96']);
const SIX_TO_FOUR = cidrs(['2002::/16'])[0]!;

export interface AddressPolicyOptions {
  allowPrivateNetworks: boolean;
  allowedAddresses: readonly string[];
}

export type AddressVerdict =
  | { allowed: true }
  | { allowed: false; reason: 'metadata-or-reserved' | 'private-network' | 'not-an-ip' };

/** The IPv4 address an IPv6 address carries (mapped, compatible, NAT64, 6to4), if any. */
function embeddedV4(ip: IpBytes): IpBytes | undefined {
  if (ip.length !== 16) return undefined;

  // IPv4-compatible (::a.b.c.d, deprecated) only when a.b.c.d isn't 0.x.x.x, so :: and ::1
  // stay themselves.
  if (inCidr(ip, MAPPED) || (inCidr(ip, COMPAT) && ip[12] !== 0)) return ip.slice(12);

  if (NAT64.some((c) => inCidr(ip, c))) return ip.slice(12);

  if (inCidr(ip, SIX_TO_FOUR)) return ip.slice(2, 6);

  return undefined;
}

/**
 * Decides whether the worker may connect to an address. IPv6 forms that carry an IPv4
 * address are judged by that address, so `::ffff:169.254.169.254` is metadata too. Only
 * global unicast IPv6 (2000::/3) counts as public.
 */
export class AddressPolicy {
  private readonly allowed: Cidr[];

  constructor(private readonly options: AddressPolicyOptions) {
    this.allowed = cidrs(options.allowedAddresses);
  }

  check(address: string): AddressVerdict {
    const ip = parseIp(address);

    if (!ip) return { allowed: false, reason: 'not-an-ip' };

    return this.checkBytes(ip);
  }

  private checkBytes(ip: IpBytes): AddressVerdict {
    const v4 = embeddedV4(ip);

    if (v4) return this.checkBytes(v4);

    if (ALWAYS.some((c) => inCidr(ip, c)))
      return { allowed: false, reason: 'metadata-or-reserved' };

    const nonPublic =
      NON_PUBLIC.some((c) => inCidr(ip, c)) || (ip.length === 16 && !inCidr(ip, GLOBAL_V6));

    if (!nonPublic) return { allowed: true };

    if (this.options.allowPrivateNetworks || this.allowed.some((c) => inCidr(ip, c)))
      return { allowed: true };

    return { allowed: false, reason: 'private-network' };
  }
}

export { formatIp };
