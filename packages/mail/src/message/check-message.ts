import { parseAddress, parseRecipients } from '../address/parse-address';
import { MailValidationError } from '../errors/mail-validation.error';
import type { Address } from '../interfaces/address.interface';
import type { Attachment, MailMessage } from '../interfaces/mail-message.interface';
import { isReactContent } from '../render/template';
import { blobName } from '../utils/blob-name';
import { describe } from '../utils/describe';
import { unsafeHeaderValue } from '../utils/unsafe-header-value';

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
