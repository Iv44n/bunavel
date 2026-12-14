export interface SentEmail {
  messageId: string;
  to: string;
  subject: string;
  /** Which try delivered it: 1 for the first. */
  attempt: number;
}
