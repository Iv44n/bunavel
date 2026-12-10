/** The token format's version, its first segment: `v1.<key id>.<payload>`. */
export const TOKEN_VERSION = 'v1';
/** AES-256: keys are 32 bytes. */
export const KEY_LENGTH = 32;
/** GCM's recommended 96-bit nonce, random per encryption. */
export const IV_LENGTH = 12;
/** GCM's full 128-bit tag. */
export const TAG_LENGTH = 16;
export const CIPHER = 'aes-256-gcm';
/** Key ids: what fits a token segment unescaped. */
export const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const BASE64URL = /^[A-Za-z0-9_-]+$/;
export const HEX_KEY = /^[0-9a-fA-F]{64}$/;
