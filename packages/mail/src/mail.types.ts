import type { Address } from './interfaces/address.interface';
import type { AnyMailTemplate, ReactElementLike } from './interfaces/mail-template.interface';

/** `'ada@example.com'`, `'Ada Lovelace <ada@example.com>'` or `{ name, address }`. */
export type AddressInput = string | Address;

/** One address or a list. */
export type Recipients = AddressInput | readonly AddressInput[];

/** Bytes of an attachment: text (UTF-8, or base64 with `encoding`), bytes, or a Blob / `Bun.file()`. */
export type AttachmentContent = string | Uint8Array | ArrayBuffer | Blob;

export type ReactContent = ReactElementLike | AnyMailTemplate;

/**
 * Whether the provider may have accepted the message despite the failure:
 * - `'not_sent'`: it definitely did not (a 4xx rejection, 429, 503, connection refused).
 * - `'unknown'`: it might have (a timeout, a dropped connection, a 500 after the request
 *   was received). Sending it elsewhere could deliver it twice.
 */
export type MailDelivery = 'not_sent' | 'unknown';
