import { inject } from '@bunavel/core';
import { SecretBox } from '../crypto/secret-box';
import type { EndpointRow } from '../interfaces/store.interface';
import { secretKey } from '../signing/secrets';
import { WEBHOOKS_OPTIONS } from '../webhooks.constants';

/**
 * Endpoint secrets at rest: sealed with `encryption.keys` (AES-256-GCM, the endpoint id as
 * associated data) or stored as they are without keys.
 */
export class WebhookSecrets {
  private readonly options = inject(WEBHOOKS_OPTIONS);
  readonly box = new SecretBox(this.options.encryptionKeys);

  onModuleInit(): void {
    if (this.options.outgoing && !this.box.enabled && process.env.NODE_ENV === 'production')
      this.options.logger.warn(
        'endpoint secrets are stored unencrypted: set encryption.keys (32-byte keys, the first encrypts)',
      );
  }

  seal(endpointId: string, secret: string): Promise<string> {
    return this.box.seal(secret, `endpoint:${endpointId}`);
  }

  open(endpointId: string, stored: string): Promise<string> {
    return this.box.open(stored, `endpoint:${endpointId}`);
  }

  /** The keys that sign for an endpoint now: its secret, plus the old one during an overlap. */
  async signingKeys(row: EndpointRow, now: number): Promise<Uint8Array[]> {
    const keys = [secretKey(await this.open(row.id, row.secret))];

    if (row.previousSecret !== null && (row.previousSecretExpiresAt ?? 0) > now)
      keys.push(secretKey(await this.open(row.id, row.previousSecret)));

    return keys;
  }
}
