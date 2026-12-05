export { MailModule, MAIL_OPTIONS } from './mail.module';
export type { MailModuleOptions, MailModuleAsyncOptions } from './mail.module';
export { Mailer } from './mailer';
export type {
  MailerOptions,
  RetryOptions,
  SendOptions,
  QueueMailOptions,
  QueuedMail,
  MailJobOptions,
  MailJobData,
} from './mailer';
export type { MailQueueOptions } from './queue';
export type {
  MailMessage,
  Attachment,
  AttachmentContent,
  PreparedMessage,
  PreparedAttachment,
} from './message';
export { formatAddress, parseAddress } from './address';
export type { Address, AddressInput, Recipients, AddressIssue } from './address';
export { template } from './render';
export type {
  MailTemplate,
  AnyMailTemplate,
  ReactElementLike,
  ReactContent,
  RenderOptions,
} from './render';
export {
  MailError,
  MailValidationError,
  MailTransportError,
  MailSendError,
  MailBatchError,
} from './errors';
export type { MailDelivery, MailTransportErrorOptions } from './errors';
export { httpError, parseRetryAfter, readBody, toBase64 } from './transport';
export type { MailTransport, TransportContext, TransportResult, SendResult } from './transport';
export { resend } from './transports/resend';
export type { ResendOptions } from './transports/resend';
export { postmark } from './transports/postmark';
export type { PostmarkOptions } from './transports/postmark';
export { testTransport, TestTransport } from './transports/test';
export type { SentMail, TestTransportOptions } from './transports/test';
export { logTransport, describeMessage } from './transports/log';
export type { LogTransportOptions } from './transports/log';
