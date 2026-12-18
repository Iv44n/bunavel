import type { ResolvedCollapse, SpanCollapseOptions } from '../interfaces/span-collapse.interface';
import {
  COLLAPSE_KEY_ATTRIBUTES,
  COLLAPSE_LIMITS,
  COLLAPSE_QUALIFIER_ATTRIBUTES,
  DEFAULT_COLLAPSE_KEEP,
} from '../telemetry.constants';

/**
 * `tracing.collapse` resolved: undefined when off (the default), else the options with
 * defaults applied. `maxQueueSize` (the batch queue) sizes the default `maxHeld`.
 */
export function collapseOf(
  input: SpanCollapseOptions | boolean | undefined,
  maxQueueSize: number,
): ResolvedCollapse | undefined {
  // Opt-in: off unless `collapse` is given.
  if (input === undefined || input === false) return undefined;

  if (input !== true && (typeof input !== 'object' || input === null || Array.isArray(input)))
    throw new Error('TelemetryModule: tracing.collapse must be a boolean or an options object');

  const o: SpanCollapseOptions = input === true ? {} : input;

  for (const k of Object.keys(o))
    if (!['enabled', 'keep', 'keyAttributes', 'maxHeld', 'maxRuns'].includes(k))
      throw new Error(`TelemetryModule: tracing.collapse.${k} is not an option`);

  if (o.enabled !== undefined && typeof o.enabled !== 'boolean')
    throw new Error('TelemetryModule: tracing.collapse.enabled must be a boolean');

  if (o.enabled === false) return undefined;

  const keep = o.keep ?? DEFAULT_COLLAPSE_KEEP;

  if (!Number.isInteger(keep) || keep < 0)
    throw new Error('TelemetryModule: tracing.collapse.keep must be a whole number, 0 or more');

  // Derived when not given: a whole number, finite whatever the batch settings.
  const derived = Math.floor(maxQueueSize * 4);
  const maxHeld =
    o.maxHeld ??
    (Number.isFinite(derived)
      ? Math.max(derived, COLLAPSE_LIMITS.maxPending)
      : COLLAPSE_LIMITS.maxPending);
  const maxRuns = o.maxRuns ?? COLLAPSE_LIMITS.maxRuns;

  for (const [name, n] of [
    ['maxHeld', maxHeld],
    ['maxRuns', maxRuns],
  ] as const)
    if (!Number.isInteger(n) || n < 1)
      throw new Error(
        `TelemetryModule: tracing.collapse.${name} must be a whole number, 1 or more`,
      );

  const keyAttributes = o.keyAttributes ?? COLLAPSE_KEY_ATTRIBUTES;

  const isName = (k: unknown): k is string => typeof k === 'string' && k !== '';

  if (
    !Array.isArray(keyAttributes) ||
    keyAttributes.length === 0 ||
    !keyAttributes.every(
      (k) => isName(k) || (Array.isArray(k) && k.length > 0 && k.every((x) => isName(x))),
    )
  )
    throw new Error(
      'TelemetryModule: tracing.collapse.keyAttributes must be a non-empty list of names (or groups of names)',
    );

  return {
    keep,
    keyAttributes: keyAttributes.map((k) => (typeof k === 'string' ? k : [...k])),
    keyNames: [...new Set([...keyAttributes.flat(), ...COLLAPSE_QUALIFIER_ATTRIBUTES])],
    maxHeld,
    maxRuns,
  };
}
