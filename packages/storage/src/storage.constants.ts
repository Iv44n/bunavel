/** S3's page size limit, which every disk's `list()` keeps to. */
export const MAX_LIST_KEYS = 1000;

/** Bun's default presign expiry, in seconds (24 hours). */
export const DEFAULT_PRESIGN_EXPIRY = 86_400;

/**
 * The directory under a LocalDisk's root that holds its temporary files and metadata. Keys
 * may not start with it (in any letter case: on a case-insensitive file system `.Bunavel`
 * is the same directory), and `list()` never shows it.
 */
export const LOCAL_INTERNAL_DIR = '.bunavel';

/** Temporary files older than this (ms) are left over from a crashed write, and removed. */
export const STALE_TMP_MS = 60 * 60 * 1000;

/** The shortest secret a LocalDisk signs URLs with. */
export const MIN_SECRET_LENGTH = 32;

/** Continuation tokens are opaque in S3; ours record whether the last entry was a common prefix. */
export const PREFIX_TOKEN = 'p:';
export const KEY_TOKEN = 'k:';
