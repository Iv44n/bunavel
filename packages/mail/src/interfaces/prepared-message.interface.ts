import type { Address } from './address.interface';

export interface PreparedAttachment {
  readonly filename: string;
  readonly content: Uint8Array;
  readonly contentType: string;
  readonly contentId?: string;
}

/** A validated, rendered message, as transports receive it. Plain data, safe to serialize. */
export interface PreparedMessage {
  readonly from: Address;
  readonly to: readonly Address[];
  readonly cc: readonly Address[];
  readonly bcc: readonly Address[];
  readonly replyTo: readonly Address[];
  readonly subject: string;
  readonly html?: string;
  readonly text?: string;
  readonly attachments: readonly PreparedAttachment[];
  readonly headers: Readonly<Record<string, string>>;
  readonly tags: Readonly<Record<string, string>>;
  readonly provider: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}
