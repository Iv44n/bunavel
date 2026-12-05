import {
  describe,
  parseAddress,
  parseRecipients,
  unsafeHeaderValue,
  type Address,
  type AddressInput,
  type Recipients,
} from './address';
import { MailValidationError } from './errors';
import { isReactContent, renderReact, type ReactContent, type RenderOptions } from './render';

/** Bytes of an attachment: text (UTF-8, or base64 with `encoding`), bytes, or a Blob / `Bun.file()`. */
export type AttachmentContent = string | Uint8Array | ArrayBuffer | Blob;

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

const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const RESERVED_HEADERS = new Set([
  'from',
  'to',
  'cc',
  'bcc',
  'reply-to',
  'subject',
  'content-type',
  'content-transfer-encoding',
  'mime-version',
]);
const CONTENT_TYPE = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+(\s*;.*)?$/;

/** Everything checked without touching attachments or rendering. */
interface Checked {
  from: Address | undefined;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  replyTo: Address[];
}

function checkStringMap(value: unknown, field: string, issues: string[], header: boolean): void {
  if (value === undefined) return;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    issues.push(`${field}: expected an object of strings, got ${describe(value)}`);
    return;
  }
  for (const [key, v] of Object.entries(value)) {
    if (typeof v !== 'string') {
      issues.push(`${field}.${key}: expected a string, got ${describe(v)}`);
      continue;
    }
    if (header) {
      if (!HEADER_NAME.test(key))
        issues.push(`${field}: ${JSON.stringify(key)} is not a valid header name`);
      else if (RESERVED_HEADERS.has(key.toLowerCase()))
        issues.push(`${field}: set ${key} with the message's own field, not a header`);
    } else if (key === '' || unsafeHeaderValue(key)) {
      issues.push(`${field}: invalid key ${JSON.stringify(key)}`);
    }
    const unsafe = unsafeHeaderValue(v);
    if (unsafe) issues.push(`${field}.${key} ${unsafe}`);
  }
}

/** Checks a message's shape. Collects every issue, then throws one MailValidationError. */
export function checkMessage(message: unknown, defaultFrom: Address | undefined): Checked {
  const issues: string[] = [];
  if (typeof message !== 'object' || message === null || Array.isArray(message))
    throw new MailValidationError([`expected a message object, got ${describe(message)}`]);
  const m = message as Partial<Record<keyof MailMessage, unknown>>;

  let from = defaultFrom;
  if (m.from !== undefined) {
    const parsed = parseAddress(m.from, 'from');
    if ('issue' in parsed) issues.push(parsed.issue);
    else from = parsed;
  } else if (!from) {
    issues.push('from: no sender (set `from` on the message or MailModule.forRoot({ from }))');
  }
  const to = parseRecipients(m.to, 'to', issues);
  const cc = parseRecipients(m.cc, 'cc', issues);
  const bcc = parseRecipients(m.bcc, 'bcc', issues);
  const replyTo = parseRecipients(m.replyTo, 'replyTo', issues);
  if (to.length === 0 && !issues.some((i) => i.startsWith('to'))) issues.push('to: no recipients');

  if (typeof m.subject !== 'string' || m.subject.trim() === '') {
    issues.push('subject: required');
  } else {
    const unsafe = unsafeHeaderValue(m.subject);
    if (unsafe) issues.push(`subject ${unsafe}`);
  }

  for (const field of ['html', 'text'] as const) {
    if (m[field] !== undefined && typeof m[field] !== 'string')
      issues.push(`${field}: expected a string, got ${describe(m[field])}`);
  }
  if (m.react !== undefined && !isReactContent(m.react))
    issues.push('react: expected a React element (<Template />) or template(Component, props)');
  if (m.react !== undefined && m.html !== undefined)
    issues.push('give either `react` or `html`, not both');
  const hasBody =
    (typeof m.html === 'string' && m.html !== '') ||
    (typeof m.text === 'string' && m.text !== '') ||
    m.react !== undefined;
  if (!hasBody) issues.push('no body: give `html`, `text` or `react`');

  checkStringMap(m.headers, 'headers', issues, true);
  checkStringMap(m.tags, 'tags', issues, false);
  if (m.provider !== undefined) {
    const p = m.provider;
    if (typeof p !== 'object' || p === null || Array.isArray(p)) {
      issues.push(`provider: expected { [transport]: { ...fields } }, got ${describe(p)}`);
    } else {
      for (const [name, fields] of Object.entries(p))
        if (typeof fields !== 'object' || fields === null || Array.isArray(fields))
          issues.push(`provider.${name}: expected an object of fields, got ${describe(fields)}`);
    }
  }

  if (m.attachments !== undefined) {
    if (!Array.isArray(m.attachments)) {
      issues.push(`attachments: expected an array, got ${describe(m.attachments)}`);
    } else {
      (m.attachments as unknown[]).forEach((a, i) =>
        checkAttachment(a, `attachments[${i}]`, issues),
      );
    }
  }

  if (issues.length > 0) throw new MailValidationError(issues);
  return { from, to, cc, bcc, replyTo };
}

function checkAttachment(a: unknown, field: string, issues: string[]): void {
  if (typeof a !== 'object' || a === null) {
    issues.push(`${field}: expected { filename, content }, got ${describe(a)}`);
    return;
  }
  const att = a as Partial<Record<keyof Attachment, unknown>>;
  const c = att.content;
  if (!(
    typeof c === 'string' ||
    c instanceof Uint8Array ||
    c instanceof ArrayBuffer ||
    c instanceof Blob
  ))
    issues.push(
      `${field}.content: expected a string, Uint8Array, ArrayBuffer or Blob, got ${describe(c)}`,
    );
  const filename = att.filename ?? blobName(c);
  if (typeof filename !== 'string' || filename === '') issues.push(`${field}.filename: required`);
  else if (unsafeHeaderValue(filename))
    issues.push(`${field}.filename ${unsafeHeaderValue(filename)}`);
  if (
    att.contentType !== undefined &&
    (typeof att.contentType !== 'string' ||
      !CONTENT_TYPE.test(att.contentType) ||
      unsafeHeaderValue(att.contentType))
  )
    issues.push(`${field}.contentType: ${JSON.stringify(att.contentType)} is not a MIME type`);
  if (
    att.contentId !== undefined &&
    (typeof att.contentId !== 'string' ||
      att.contentId === '' ||
      unsafeHeaderValue(att.contentId) ||
      /[<>\s]/.test(att.contentId))
  )
    issues.push(`${field}.contentId: invalid ${JSON.stringify(att.contentId)}`);
  if (att.encoding !== undefined && att.encoding !== 'utf8' && att.encoding !== 'base64')
    issues.push(`${field}.encoding: expected 'utf8' or 'base64'`);
}

/** The base name of a `Bun.file()` (or File) attachment. */
function blobName(content: unknown): string | undefined {
  const name = content instanceof Blob ? (content as Blob & { name?: unknown }).name : undefined;
  return typeof name === 'string' && name !== '' ? (name.split(/[\\/]/).pop() ?? name) : undefined;
}

async function prepareAttachment(a: Attachment): Promise<PreparedAttachment> {
  const c = a.content;
  let content: Uint8Array;
  if (typeof c === 'string')
    content = a.encoding === 'base64' ? Buffer.from(c, 'base64') : new TextEncoder().encode(c);
  else if (c instanceof Uint8Array) content = c;
  else if (c instanceof ArrayBuffer) content = new Uint8Array(c);
  else content = await c.bytes();
  const blobType = c instanceof Blob && c.type ? c.type : undefined;
  const contentType = a.contentType ?? blobType ?? 'application/octet-stream';
  return {
    filename: a.filename ?? blobName(c)!,
    content,
    // Bun.file() types carry a charset (text/plain;charset=utf-8); keep it.
    contentType,
    ...(a.contentId === undefined ? {} : { contentId: a.contentId }),
  };
}

/**
 * Validates a message, reads its attachments and renders `react`. Throws
 * MailValidationError listing every problem; nothing is sent then.
 */
export async function prepareMessage(
  message: MailMessage,
  defaultFrom: Address | undefined,
  render: RenderOptions = {},
): Promise<PreparedMessage> {
  const checked = checkMessage(message, defaultFrom);
  let html = message.html;
  let text = message.text;
  if (message.react !== undefined) {
    const rendered = await renderReact(message.react, render);
    html = rendered.html;
    text ??= rendered.text;
  }
  const attachments = await Promise.all((message.attachments ?? []).map(prepareAttachment));
  return {
    from: checked.from!,
    to: checked.to,
    cc: checked.cc,
    bcc: checked.bcc,
    replyTo: checked.replyTo,
    subject: message.subject,
    ...(html === undefined || html === '' ? {} : { html }),
    ...(text === undefined || text === '' ? {} : { text }),
    attachments,
    headers: { ...message.headers },
    tags: { ...message.tags },
    provider: { ...message.provider },
  };
}
