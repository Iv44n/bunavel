import { inject } from '@bunavel/core';
import { InvalidWebhookEndpointError, WebhookEndpointNotFoundError } from '../errors';
import { WebhooksEvents } from '../events/webhooks-events';
import type {
  CreatedWebhookEndpoint,
  CreateWebhookEndpointInput,
  ListOptions,
  RotateSecretOptions,
  UpdateWebhookEndpointInput,
  WebhookEndpoint,
  WebhookScope,
} from '../interfaces/endpoint.interface';
import type { EndpointPatch, EndpointRow } from '../interfaces/store.interface';
import { UrlPolicy } from '../security/url-policy';
import { generateSecret, normalizeSecret } from '../signing/secrets';
import { WebhooksStorage } from '../stores/webhooks-storage';
import { toEndpoint } from '../utils/mappers';
import { toMs } from '../utils/to-ms';
import { WEBHOOKS_OPTIONS } from '../webhooks.constants';
import { disableEndpoint } from './endpoint-state';
import { WebhookSecrets } from './webhook-secrets';

export const tenantOf = (scope: WebhookScope): string => {
  const t = scope?.tenant;

  if (typeof t !== 'string' || t === '' || t.length > 191)
    throw new InvalidWebhookEndpointError('scope.tenant must be a string of 1 to 191 characters');

  return t;
};

export const pageSize = (limit: number | undefined): number => {
  const n = limit ?? 50;

  if (!Number.isSafeInteger(n) || n < 1 || n > 500)
    throw new RangeError('limit must be an integer from 1 to 500');

  return n;
};

/**
 * Subscriptions: `inject(WebhookEndpoints)`. Every call takes `{ tenant }`; another tenant's
 * endpoint is "not found". The secret is returned by `create()`, `rotateSecret()` and
 * `getSecret()` only.
 */
export class WebhookEndpoints {
  private readonly options = inject(WEBHOOKS_OPTIONS);
  private readonly store = inject(WebhooksStorage).store;
  private readonly secrets = inject(WebhookSecrets);
  private readonly events = inject(WebhooksEvents);
  private readonly policy = new UrlPolicy(this.options.delivery);

  async create(
    scope: WebhookScope,
    input: CreateWebhookEndpointInput,
  ): Promise<CreatedWebhookEndpoint> {
    const tenant = tenantOf(scope);

    if (typeof input !== 'object' || input === null)
      throw new InvalidWebhookEndpointError('create() needs { url, eventTypes }');

    const now = Date.now();
    const id = `ep_${Bun.randomUUIDv7().replaceAll('-', '')}`;
    const secret = input.secret === undefined ? generateSecret() : this.checkSecret(input.secret);
    const row: EndpointRow = {
      id,
      tenant,
      url: this.policy.check(input.url),
      description: this.description(input.description) ?? null,
      eventTypes: this.types(input.eventTypes),
      enabled: input.enabled ?? true,
      disabledReason: input.enabled === false ? 'manual' : null,
      disabledAt: input.enabled === false ? now : null,
      secret: await this.secrets.seal(id, secret),
      previousSecret: null,
      previousSecretExpiresAt: null,
      failingSince: null,
      pausedUntil: null,
      metadata: this.metadata(input.metadata),
      createdAt: now,
      updatedAt: now,
    };

    await this.store.insertEndpoint(row);

    return { endpoint: toEndpoint(row, now), secret };
  }

  async list(scope: WebhookScope, options: ListOptions = {}): Promise<WebhookEndpoint[]> {
    const rows = await this.store.listEndpoints(tenantOf(scope), {
      limit: pageSize(options.limit),
      after: options.after,
    });
    const now = Date.now();

    return rows.map((r) => toEndpoint(r, now));
  }

  async get(scope: WebhookScope, id: string): Promise<WebhookEndpoint> {
    return toEndpoint(await this.row(scope, id), Date.now());
  }

  async update(
    scope: WebhookScope,
    id: string,
    input: UpdateWebhookEndpointInput,
  ): Promise<WebhookEndpoint> {
    const row = await this.row(scope, id);
    const now = Date.now();
    const patch: EndpointPatch = { updatedAt: now };

    if (input.url !== undefined) patch.url = this.policy.check(input.url);

    if (input.eventTypes !== undefined) patch.eventTypes = this.types(input.eventTypes);

    if (input.description !== undefined)
      patch.description = this.description(input.description) ?? null;

    if (input.metadata !== undefined) patch.metadata = this.metadata(input.metadata);

    if (input.enabled === true && !row.enabled)
      Object.assign(patch, {
        enabled: true,
        disabledReason: null,
        disabledAt: null,
        failingSince: null,
        pausedUntil: null,
      });

    const updated = (await this.store.updateEndpoint(id, patch)) ?? row;

    if (input.enabled === false && row.enabled)
      await disableEndpoint(this.store, this.events, updated, 'manual', now);

    return this.get(scope, id);
  }

  /** Delete it; its pending deliveries fail with `endpoint-deleted`. */
  async delete(scope: WebhookScope, id: string): Promise<void> {
    const tenant = tenantOf(scope);

    if (!(await this.store.deleteEndpoint(id, tenant))) throw new WebhookEndpointNotFoundError(id);

    await this.store.failPending(id, 'endpoint-deleted', Date.now());
  }

  /**
   * A new secret. The old one keeps signing for `overlap` (default `secretRotationOverlap`):
   * every request carries both signatures, so the receiver can switch whenever it likes.
   */
  async rotateSecret(
    scope: WebhookScope,
    id: string,
    options: RotateSecretOptions = {},
  ): Promise<{ secret: string; previousSecretExpiresAt: Date | undefined }> {
    const row = await this.row(scope, id);
    const now = Date.now();
    const overlap =
      options.overlap === undefined
        ? this.options.secretRotationOverlap
        : toMs(options.overlap, 'rotateSecret overlap', true);
    const secret =
      options.secret === undefined ? generateSecret() : this.checkSecret(options.secret);
    const expires = overlap > 0 ? now + overlap : null;

    await this.store.updateEndpoint(id, {
      secret: await this.secrets.seal(id, secret),
      // Re-sealed so it's under the current key even if the row predates a key rotation.
      previousSecret:
        expires === null
          ? null
          : await this.secrets.seal(id, await this.secrets.open(id, row.secret)),
      previousSecretExpiresAt: expires,
      updatedAt: now,
    });

    return { secret, previousSecretExpiresAt: expires === null ? undefined : new Date(expires) };
  }

  /** The current secret (to show it again, or for the receiver's config). */
  async getSecret(scope: WebhookScope, id: string): Promise<string> {
    const row = await this.row(scope, id);

    return this.secrets.open(id, row.secret);
  }

  /**
   * Re-seal every secret under the first encryption key (after putting a new key first).
   * Resolves how many endpoints were rewritten; afterwards the old key can be dropped.
   */
  async reencryptSecrets(): Promise<number> {
    let after: string | undefined;
    let n = 0;

    for (;;) {
      const page = await this.store.listEndpoints(undefined, { limit: 200, after });

      for (const row of page) if (await this.reseal(row)) n++;

      if (page.length < 200) return n;

      after = page.at(-1)!.id;
    }
  }

  /**
   * Re-seal one endpoint's secrets under the first key. The write only lands if the stored
   * values are still the ones read (compare and swap), so a rotateSecret() racing it isn't
   * undone; on a miss the row is read again and the re-seal retried.
   */
  private async reseal(first: EndpointRow): Promise<boolean> {
    let row: EndpointRow | undefined = first;

    for (let attempt = 0; row && attempt < 5; attempt++) {
      const { id, secret, previousSecret } = row;
      const stale =
        (await this.secrets.box.stale(secret)) ||
        (previousSecret !== null && (await this.secrets.box.stale(previousSecret)));

      if (!stale) return false;

      const reseal = async (s: string) => this.secrets.seal(id, await this.secrets.open(id, s));
      const next = {
        secret: await reseal(secret),
        previousSecret: previousSecret === null ? null : await reseal(previousSecret),
      };

      if (await this.store.swapSecrets(id, { secret, previousSecret }, next)) return true;

      row = await this.store.getEndpoint(id);
    }

    return false;
  }

  private async row(scope: WebhookScope, id: string): Promise<EndpointRow> {
    const tenant = tenantOf(scope);
    const row = typeof id === 'string' ? await this.store.getEndpoint(id, tenant) : undefined;

    if (!row) throw new WebhookEndpointNotFoundError(String(id));

    return row;
  }

  private checkSecret(secret: string): string {
    try {
      return normalizeSecret(secret);
    } catch (error) {
      throw new InvalidWebhookEndpointError((error as Error).message);
    }
  }

  private types(list: readonly string[]): string[] {
    if (!Array.isArray(list) || list.length === 0)
      throw new InvalidWebhookEndpointError('eventTypes must list at least one type (or "*")');

    const known = this.options.eventTypes;

    for (const t of list)
      if (typeof t !== 'string' || (t !== '*' && known.size > 0 && !known.has(t)))
        throw new InvalidWebhookEndpointError(`unknown event type "${String(t)}"`);

    return [...new Set(list)];
  }

  private description(text: string | null | undefined): string | undefined {
    if (text === null || text === undefined) return undefined;

    if (typeof text !== 'string' || text.length > 1000)
      throw new InvalidWebhookEndpointError(
        'description must be a string of at most 1000 characters',
      );

    return text;
  }

  private metadata(value: Record<string, string> | undefined): Record<string, string> {
    if (value === undefined) return {};

    if (
      typeof value !== 'object' ||
      value === null ||
      Array.isArray(value) ||
      !Object.values(value).every((v) => typeof v === 'string')
    )
      throw new InvalidWebhookEndpointError('metadata must be an object of string values');

    return { ...value };
  }
}
