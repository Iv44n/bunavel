// CR, LF and NUL end a header line: in a subject, name or address they let the caller add
// headers (Bcc...) of their own. Other line breaks (NEL U+0085, U+2028, U+2029) may be
// treated as one by some software, and other C0/C1 controls and DEL don't belong in headers.
// oxlint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const LINE_BREAK = /[\r\n\u0085\u2028\u2029]/;

/** Why a header value is unsafe, or undefined. */
export function unsafeHeaderValue(value: string): string | undefined {
  if (LINE_BREAK.test(value)) return 'contains a line break (CR/LF), which could inject headers';

  if (CONTROL.test(value)) return 'contains a control character';

  return undefined;
}
