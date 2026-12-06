import type { AddressInput, AttachmentContent, ReactContent, Recipients } from '../mail.types';

export interface Attachment {
  /** Required unless `content` is a `Bun.file()`, whose base name is used. */
  filename?: string;
  content: AttachmentContent;
  /** Default: the Blob's type (`Bun.file()` guesses it from the extension), else `application/octet-stream`. */
  contentType?: string;
  /** How a string `content` is encoded. Default `'utf8'` (the string is the file's text). */
  encoding?: 'utf8' | 'base64';
  /** Makes it an inline attachment, referenced from the HTML as `<img src="cid:logo">`. */
  contentId?: string;
}

/** A message to send. */
export interface MailMessage {
  /** Default: `MailModule.forRoot({ from })`. */
  from?: AddressInput;
  to: Recipients;
  cc?: Recipients;
  bcc?: Recipients;
  replyTo?: Recipients;
  subject: string;
  html?: string;
  /** Generated from `react` when omitted. With only `html`, providers may generate it. */
  text?: string;
  /** A React Email element (`<Welcome name="Ada" />`) or `template(Welcome, props)`. */
  react?: ReactContent;
  attachments?: readonly Attachment[];
  /** Extra headers (`List-Unsubscribe`...). From, To, Subject and the like go in their fields. */
  headers?: Readonly<Record<string, string>>;
  /** Key/value tags: Resend `tags`, Postmark `Metadata`. */
  tags?: Readonly<Record<string, string>>;
  /**
   * Provider-specific fields, by transport name, merged into that provider's request body
   * as is: `{ resend: { scheduled_at: 'in 1 hour' }, postmark: { MessageStream: 'broadcast' } }`.
   */
  provider?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}
