/** A buffered response: the body is read once, as text and (for JSON) parsed. */
export interface TestResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  /** The body as text. */
  text: string;
  /** The parsed body for JSON content types, else the text ('' for none). */
  body: unknown;
  /** The original Response (its body is already consumed). */
  response: Response;
}
