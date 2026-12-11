import type { Address } from '../interfaces/address.interface';
import type { Attachment, MailMessage } from '../interfaces/mail-message.interface';
import type { PreparedAttachment, PreparedMessage } from '../interfaces/prepared-message.interface';
import type { RenderOptions } from '../interfaces/render-options.interface';
import { renderReact } from '../render/render-react';
import { blobName } from '../utils/blob-name';
import { checkMessage } from './check-message';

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
