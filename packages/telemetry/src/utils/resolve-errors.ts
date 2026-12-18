import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DEFAULT_ERROR_TRACKING,
  DEFAULT_SOURCE_CONTEXT,
  ERROR_LIMITS,
} from '../errors/errors.constants';
import type {
  ErrorTrackingOptions,
  ResolvedErrorTracking,
} from '../interfaces/error-tracking-options.interface';

/** A whole number from 0 to `max`, else a TelemetryModule error naming the option. */
function count(value: number | undefined, fallback: number, max: number, name: string): number {
  if (value === undefined) return fallback;

  if (!Number.isInteger(value) || value < 0 || value > max)
    throw new Error(
      `TelemetryModule: tracing.errors.${name} must be a whole number from 0 to ${max}`,
    );

  return value;
}

/** `tracing.errors` with defaults applied, validated. */
export function errorsOf(o: ErrorTrackingOptions = {}): ResolvedErrorTracking {
  const d = DEFAULT_ERROR_TRACKING;
  const sc = o.sourceContext;
  const context = typeof sc === 'object' ? sc : sc ? {} : undefined;

  return {
    maxCauseDepth: count(
      o.maxCauseDepth,
      d.maxCauseDepth,
      ERROR_LIMITS.maxCauseDepth,
      'maxCauseDepth',
    ),
    maxAggregateErrors: count(
      o.maxAggregateErrors,
      d.maxAggregateErrors,
      ERROR_LIMITS.maxAggregateErrors,
      'maxAggregateErrors',
    ),
    sourceContext: context && {
      lines: count(
        context.lines,
        DEFAULT_SOURCE_CONTEXT.lines,
        ERROR_LIMITS.contextLines,
        'sourceContext.lines',
      ),
      frames: count(
        context.frames,
        DEFAULT_SOURCE_CONTEXT.frames,
        ERROR_LIMITS.contextFrames,
        'sourceContext.frames',
      ),
      root: realRoot(context.root ?? process.cwd()),
    },
    unhandled: unhandledOf(o.unhandled, d.unhandled),
  };
}

/** The real path of the root (stacks name real paths: /private/var, not /var). */
function realRoot(root: string): string {
  if (typeof root !== 'string' || root === '')
    throw new Error('TelemetryModule: tracing.errors.sourceContext.root must be a path');

  try {
    return realpathSync(root);
  } catch {
    return resolve(root);
  }
}

function unhandledOf(
  input: ErrorTrackingOptions['unhandled'],
  defaults: ResolvedErrorTracking['unhandled'],
): ResolvedErrorTracking['unhandled'] {
  if (typeof input === 'boolean') return { exceptions: input, rejections: input };

  return {
    exceptions: input?.exceptions ?? defaults.exceptions,
    rejections: input?.rejections ?? defaults.rejections,
  };
}
