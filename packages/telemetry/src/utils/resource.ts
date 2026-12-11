import { hostname } from 'node:os';
import type { AttributeValue } from '@bunavel/core/internal';
import { keyValues, type KeyValue } from '../export/otlp-json';
import { TELEMETRY_VERSION } from '../telemetry.constants';

/** OTEL_RESOURCE_ATTRIBUTES: `key=value,key2=value2`, values percent-decoded. */
export function parseResourceAttributes(value: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};

  if (!value) return out;

  for (const pair of value.split(',')) {
    const i = pair.indexOf('=');

    if (i <= 0) continue;

    const key = pair.slice(0, i).trim();
    let v = pair.slice(i + 1).trim();

    try {
      v = decodeURIComponent(v);
    } catch {}

    if (key) out[key] = v;
  }

  return out;
}

/**
 * The resource every span and metric is reported with: `service.name` (option, then
 * OTEL_SERVICE_NAME, then OTEL_RESOURCE_ATTRIBUTES, then `unknown_service:bun`), the SDK and
 * runtime, the host and process, then OTEL_RESOURCE_ATTRIBUTES and the module's `resource`.
 */
export function buildResource(options: {
  serviceName?: string;
  serviceVersion?: string;
  resource?: Record<string, AttributeValue>;
}): { serviceName: string; attributes: KeyValue[] } {
  const env = parseResourceAttributes(process.env.OTEL_RESOURCE_ATTRIBUTES);
  const serviceName =
    options.serviceName ??
    process.env.OTEL_SERVICE_NAME ??
    env['service.name'] ??
    'unknown_service:bun';
  const attributes: Record<string, AttributeValue> = {
    'telemetry.sdk.name': 'bunavel',
    'telemetry.sdk.language': 'nodejs',
    'telemetry.sdk.version': TELEMETRY_VERSION,
    'process.runtime.name': 'bun',
    'process.runtime.version': Bun.version,
    'process.pid': process.pid,
    'host.name': hostname(),
    ...env,
    ...options.resource,
    'service.name': serviceName,
  };

  if (options.serviceVersion) attributes['service.version'] = options.serviceVersion;

  return { serviceName, attributes: keyValues(attributes) };
}
