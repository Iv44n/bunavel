import type {
  AttemptRow,
  DeliveryRow,
  EndpointPatch,
  EndpointRow,
  MessageRow,
} from '../../interfaces/store.interface';

type Raw = Record<string, unknown>;

/** Bigints come back as strings on Postgres and (when large) MySQL. */
export const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v));
const opt = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

function json<T>(v: unknown, fallback: T): T {
  if (typeof v !== 'string') return fallback;

  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

export function endpointFrom(r: Raw): EndpointRow {
  return {
    id: String(r.id),
    tenant: String(r.tenant),
    url: String(r.url),
    description: str(r.description),
    eventTypes: json<string[]>(r.event_types, []),
    enabled: num(r.enabled) === 1,
    disabledReason: str(r.disabled_reason),
    disabledAt: opt(r.disabled_at),
    secret: String(r.secret),
    previousSecret: str(r.previous_secret),
    previousSecretExpiresAt: opt(r.previous_secret_expires_at),
    failingSince: opt(r.failing_since),
    pausedUntil: opt(r.paused_until),
    metadata: json<Record<string, string>>(r.metadata, {}),
    createdAt: num(r.created_at),
    updatedAt: num(r.updated_at),
  };
}

/** An endpoint row as columns. */
export function endpointColumns(row: EndpointRow): Raw {
  return {
    id: row.id,
    tenant: row.tenant,
    ...patchColumns(row),
    created_at: row.createdAt,
  };
}

const COLUMNS: Record<keyof EndpointPatch, string> = {
  url: 'url',
  description: 'description',
  eventTypes: 'event_types',
  enabled: 'enabled',
  disabledReason: 'disabled_reason',
  disabledAt: 'disabled_at',
  secret: 'secret',
  previousSecret: 'previous_secret',
  previousSecretExpiresAt: 'previous_secret_expires_at',
  failingSince: 'failing_since',
  pausedUntil: 'paused_until',
  metadata: 'metadata',
  updatedAt: 'updated_at',
};

/** The columns a patch sets (undefined fields are left alone). */
export function patchColumns(patch: EndpointPatch): Raw {
  const out: Raw = {};

  for (const [key, column] of Object.entries(COLUMNS) as Array<[keyof EndpointPatch, string]>) {
    const value = patch[key];

    if (value === undefined) continue;

    if (key === 'eventTypes' || key === 'metadata') out[column] = JSON.stringify(value);
    else if (key === 'enabled') out[column] = value ? 1 : 0;
    else out[column] = value;
  }

  return out;
}

export function messageFrom(r: Raw): MessageRow {
  return {
    id: String(r.id),
    tenant: String(r.tenant),
    type: String(r.type),
    body: String(r.body),
    createdAt: num(r.created_at),
  };
}

export function deliveryFrom(r: Raw): DeliveryRow {
  return {
    id: String(r.id),
    messageId: String(r.message_id),
    endpointId: String(r.endpoint_id),
    tenant: String(r.tenant),
    type: String(r.type),
    status: String(r.status) as DeliveryRow['status'],
    attempts: num(r.attempts),
    nextAttemptAt: opt(r.next_attempt_at),
    lockedUntil: opt(r.locked_until),
    lockedBy: str(r.locked_by),
    lastStatusCode: opt(r.last_status_code),
    lastError: str(r.last_error),
    failureReason: str(r.failure_reason),
    createdAt: num(r.created_at),
    updatedAt: num(r.updated_at),
    completedAt: opt(r.completed_at),
  };
}

export function attemptFrom(r: Raw): AttemptRow {
  return {
    deliveryId: String(r.delivery_id),
    n: num(r.n),
    startedAt: num(r.started_at),
    durationMs: num(r.duration_ms),
    statusCode: opt(r.status_code),
    ok: num(r.ok) === 1,
    error: str(r.error),
    response: str(r.response),
  };
}
