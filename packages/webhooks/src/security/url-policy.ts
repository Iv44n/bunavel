import { InvalidWebhookEndpointError } from '../errors';
import { AddressPolicy, type AddressPolicyOptions } from './address-policy';
import { parseIp } from './ip';

/** Hostnames refused whatever the options (metadata services by name). */
const METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
  'instance-data.ec2.internal',
]);

export interface UrlPolicyOptions extends AddressPolicyOptions {
  allowHttp: boolean;
}

/** The host of a URL without IPv6 brackets. */
export const bareHost = (url: URL): string => url.hostname.replace(/^\[|\]$/g, '');

/**
 * Checks an endpoint URL when it's saved: https (http with `allowHttp`), no credentials, no
 * fragment, and a host that isn't localhost, a metadata name or a blocked IP literal. The
 * resolved addresses are checked again at every send, since DNS can change.
 */
export class UrlPolicy {
  readonly addresses: AddressPolicy;

  constructor(private readonly options: UrlPolicyOptions) {
    this.addresses = new AddressPolicy(options);
  }

  /** The URL normalized, or an InvalidWebhookEndpointError saying why not. */
  check(input: unknown): string {
    const refuse = (why: string): never => {
      throw new InvalidWebhookEndpointError(`webhook endpoint URL refused: ${why}`);
    };

    if (typeof input !== 'string' || input.length === 0) return refuse('it must be a string');

    if (input.length > 2048) return refuse('it is longer than 2048 characters');

    let url: URL;

    try {
      url = new URL(input);
    } catch {
      return refuse('it is not a valid URL');
    }

    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && this.options.allowHttp))
      refuse(this.options.allowHttp ? 'it must be http or https' : 'it must be https');

    if (url.username || url.password) refuse('it must not carry credentials');

    if (url.hash) refuse('it must not have a fragment');

    const host = bareHost(url).toLowerCase().replace(/\.$/, '');

    if (host === '') refuse('it has no host');

    if (METADATA_HOSTS.has(host)) refuse('its host is a cloud metadata service');

    if ((host === 'localhost' || host.endsWith('.localhost')) && !this.options.allowPrivateNetworks)
      refuse('its host is localhost');

    if (parseIp(host)) {
      const verdict = this.addresses.check(host);

      if (!verdict.allowed) refuse(`its address is blocked (${verdict.reason})`);
    }

    return url.href;
  }
}
