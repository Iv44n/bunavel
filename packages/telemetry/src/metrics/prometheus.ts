import { validPoints } from '../export/otlp-metrics';
import type { HistogramValue, MetricData } from '../interfaces/metric-data.interface';

/** Prometheus unit suffixes for OpenTelemetry units. */
const UNITS: Record<string, string> = {
  s: 'seconds',
  ms: 'milliseconds',
  By: 'bytes',
  '1': 'ratio',
};

function sanitize(name: string): string {
  const out = name.replace(/[^a-zA-Z0-9_:]/g, '_');

  return /^[0-9]/.test(out) ? `_${out}` : out;
}

/** `http.server.request.duration` (unit `s`) → `http_server_request_duration_seconds`. */
export function prometheusName(m: MetricData): string {
  let name = sanitize(m.name);
  const unit = m.unit && !m.unit.startsWith('{') ? (UNITS[m.unit] ?? sanitize(m.unit)) : undefined;

  if (unit && !(unit === 'ratio' && m.type !== 'gauge') && !name.endsWith(`_${unit}`))
    name += `_${unit}`;

  if (m.type === 'sum' && m.monotonic && !name.endsWith('_total')) name += '_total';

  return name;
}

const escapeLabel = (v: string) =>
  v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
const escapeHelp = (v: string) => v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n');

/** A label name: `[a-zA-Z_][a-zA-Z0-9_]*` (unlike metric names, no `:`). */
function labelName(key: string): string {
  const out = key.replace(/[^a-zA-Z0-9_]/g, '_');

  return /^[0-9]/.test(out) ? `_${out}` : out;
}

function labels(
  attributes: Record<string, string | number | boolean>,
  extra?: [string, string],
  /** A histogram's: its own `le` label, which an attribute can't take. */
  histogram = false,
): string {
  const parts: string[] = [];
  const names = new Set<string>(histogram ? ['le'] : []);

  for (const k of Object.keys(attributes).sort()) {
    const v: unknown = attributes[k];

    // As in OTLP: a value that isn't a string, number or boolean is left out.
    if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') continue;

    // Names that sanitize alike (`a.b`, `a_b`): the first, in sorted key order, is kept.
    const name = labelName(k);

    if (names.has(name)) continue;

    names.add(name);
    parts.push(`${name}="${escapeLabel(String(v))}"`);
  }

  if (extra) parts.push(`${extra[0]}="${extra[1]}"`);

  return parts.length ? `{${parts.join(',')}}` : '';
}

function num(v: number): string {
  if (v === Infinity) return '+Inf';

  if (v === -Infinity) return '-Inf';

  return Number.isNaN(v) ? 'NaN' : String(v);
}

/** The Prometheus text exposition format (version 0.0.4) for collected metrics. */
export function renderPrometheus(metrics: readonly MetricData[]): string {
  let out = '';
  // Metric names that sanitize alike (`a.b`, `a_b`) would repeat `# TYPE`, which scrapers
  // refuse: the first is written, later ones are left out.
  const written = new Set<string>();

  for (const m of metrics) {
    const name = prometheusName(m);

    if (written.has(name)) continue;

    written.add(name);
    const type =
      m.type === 'histogram' ? 'histogram' : m.type === 'sum' && m.monotonic ? 'counter' : 'gauge';

    if (m.description) out += `# HELP ${name} ${escapeHelp(m.description)}\n`;

    out += `# TYPE ${name} ${type}\n`;

    for (const p of validPoints(m)) {
      if (m.type !== 'histogram') {
        out += `${name}${labels(p.attributes)} ${num(p.value as number)}\n`;
        continue;
      }

      const h = p.value as HistogramValue;
      const base = name;
      let cumulative = 0;
      const bounds = m.bounds ?? [];

      for (let i = 0; i < bounds.length; i++) {
        cumulative += h.buckets[i]!;
        out += `${base}_bucket${labels(p.attributes, ['le', num(bounds[i]!)], true)} ${cumulative}\n`;
      }

      out += `${base}_bucket${labels(p.attributes, ['le', '+Inf'], true)} ${h.count}\n`;
      out += `${base}_sum${labels(p.attributes, undefined, true)} ${num(h.sum)}\n`;
      out += `${base}_count${labels(p.attributes, undefined, true)} ${h.count}\n`;
    }
  }

  return out;
}

export const PROMETHEUS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';
