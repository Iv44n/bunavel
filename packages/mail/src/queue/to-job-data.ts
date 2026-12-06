import type { MailJobData } from '../interfaces/mail-job.interface';
import type { PreparedMessage } from '../interfaces/prepared-message.interface';

export function toJobData(m: PreparedMessage, idempotencyKey: string): MailJobData {
  return {
    v: 1,
    idempotencyKey,
    message: {
      from: m.from,
      to: m.to,
      cc: m.cc,
      bcc: m.bcc,
      replyTo: m.replyTo,
      subject: m.subject,
      ...(m.html === undefined ? {} : { html: m.html }),
      ...(m.text === undefined ? {} : { text: m.text }),
      attachments: m.attachments.map((a) => ({
        filename: a.filename,
        content: Buffer.from(a.content.buffer, a.content.byteOffset, a.content.byteLength).toString(
          'base64',
        ),
        encoding: 'base64' as const,
        contentType: a.contentType,
        ...(a.contentId === undefined ? {} : { contentId: a.contentId }),
      })),
      headers: m.headers,
      tags: m.tags,
      provider: m.provider,
    },
  };
}
