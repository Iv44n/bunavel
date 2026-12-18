import type { ResolvedErrorTracking } from '../interfaces/error-tracking-options.interface';

/**
 * Cause chains followed and aggregate errors listed, by default; no source context; uncaught
 * exceptions recorded (passively), unhandled rejections not (that needs a listener).
 */
export const DEFAULT_ERROR_TRACKING: ResolvedErrorTracking = {
  maxCauseDepth: 8,
  maxAggregateErrors: 10,
  sourceContext: undefined,
  unhandled: { exceptions: true, rejections: false },
};

/** Source context defaults: lines around the frame's line, and app frames given context. */
export const DEFAULT_SOURCE_CONTEXT = { lines: 3, frames: 3 };

/** Upper bounds a configuration can't exceed (one error must stay cheap to describe). */
export const ERROR_LIMITS = {
  maxCauseDepth: 32,
  maxAggregateErrors: 100,
  contextLines: 20,
  contextFrames: 10,
};

/** `exception.message` is cut at this length, after redaction. */
export const MAX_MESSAGE = 8192;

/** `exception.stacktrace`, causes included, is cut at this length, after redaction. */
export const MAX_STACKTRACE = 32_768;

/** One error's own stack is cut at this length before causes are appended. */
export const MAX_ONE_STACK = 8192;

/** Errors described in one chain at most, aggregate children included. */
export const MAX_CHAIN_ERRORS = 64;

/** The source context attribute is cut at this length. */
export const MAX_SOURCE_CONTEXT = 8192;

/** A source line longer than this is cut (minified code is one long line). */
export const MAX_SOURCE_LINE = 240;

/** Files (sources and maps) larger than this are not read for source context. */
export const MAX_SOURCE_FILE_BYTES = 8 * 1024 * 1024;

/** Files kept in the source context cache; the least recently used goes first. */
export const SOURCE_CACHE_SIZE = 64;

/** Characters of source kept in the cache at most, all files together. */
export const SOURCE_CACHE_CHARS = 32 * 1024 * 1024;

/** ms a file's stat is trusted before it's checked again for a change. */
export const SOURCE_STAT_TTL_MS = 2000;

/** Extensions of files read for source context: code, never config or data. */
export const SOURCE_EXTENSIONS = /\.(?:[cm]?[jt]sx?)$/;

/** The source context attribute: the lines around the top app frames, as readable text. */
export const SOURCE_CONTEXT_ATTRIBUTE = 'bunavel.exception.source_context';

/** ms a flush started for a process about to exit on an error may take. */
export const EXIT_FLUSH_MS = 1000;
