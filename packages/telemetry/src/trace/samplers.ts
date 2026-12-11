import type { SpanContext } from '../interfaces/span-context.interface';
import type { Sampler } from '../interfaces/sampler.interface';

/** Samples every trace. */
export const alwaysOn: Sampler = {
  shouldSample: () => true,
  constant: true,
  toString: () => 'AlwaysOnSampler',
};

/** Samples nothing (spans still propagate their context, unsampled). */
export const alwaysOff: Sampler = {
  shouldSample: () => false,
  constant: false,
  toString: () => 'AlwaysOffSampler',
};

/**
 * Samples a share of traces, decided by the trace id so every service agrees: the trace id's
 * last 14 hex digits, read as a fraction, below `ratio`.
 */
export function traceIdRatio(ratio: number): Sampler {
  if (!(ratio >= 0 && ratio <= 1))
    throw new RangeError(`traceIdRatio: ratio must be between 0 and 1, got ${ratio}`);

  const bound = ratio * 2 ** 56;

  return {
    shouldSample: (traceId) => ratio >= 1 || Number.parseInt(traceId.slice(-14), 16) < bound,
    toString: () => `TraceIdRatioBased{${ratio}}`,
  };
}

export interface ParentBasedOptions {
  /** For traces this service starts. */
  root: Sampler;
  remoteParentSampled?: Sampler;
  remoteParentNotSampled?: Sampler;
  localParentSampled?: Sampler;
  localParentNotSampled?: Sampler;
}

/** Follows the parent's decision; `root` decides for new traces. */
export function parentBased(options: ParentBasedOptions | Sampler): Sampler {
  const o: ParentBasedOptions = 'shouldSample' in options ? { root: options } : options;
  const rs = o.remoteParentSampled ?? alwaysOn;
  const rn = o.remoteParentNotSampled ?? alwaysOff;
  const ls = o.localParentSampled ?? alwaysOn;
  const ln = o.localParentNotSampled ?? alwaysOff;

  return {
    shouldSample(traceId, parent: SpanContext | undefined, name, kind) {
      if (!parent) return o.root.shouldSample(traceId, undefined, name, kind);

      const sampled = (parent.traceFlags & 1) === 1;
      const s = parent.isRemote ? (sampled ? rs : rn) : sampled ? ls : ln;

      return s.shouldSample(traceId, parent, name, kind);
    },
    toString: () => `ParentBased{root=${String(o.root)}}`,
  };
}

/** A sampler from OTEL_TRACES_SAMPLER / OTEL_TRACES_SAMPLER_ARG's names. */
export function samplerFromName(name: string, arg: string | undefined): Sampler {
  const ratio = () => {
    const n = arg === undefined || arg === '' ? 1 : Number(arg);

    return Number.isFinite(n) && n >= 0 && n <= 1 ? n : 1;
  };

  switch (name.trim().toLowerCase()) {
    case 'always_on':
      return alwaysOn;
    case 'always_off':
      return alwaysOff;
    case 'traceidratio':
      return traceIdRatio(ratio());
    case 'parentbased_always_on':
      return parentBased(alwaysOn);
    case 'parentbased_always_off':
      return parentBased(alwaysOff);
    case 'parentbased_traceidratio':
      return parentBased(traceIdRatio(ratio()));
    default:
      throw new Error(`Unknown sampler "${name}" (OTEL_TRACES_SAMPLER)`);
  }
}
