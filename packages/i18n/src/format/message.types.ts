/** `{name}`: the argument as text. */
export interface ArgPart {
  readonly k: 0;
  readonly name: string;
}

/** `{n, number}`, `{n, number, percent}`: the argument through Intl.NumberFormat. */
export interface NumberPart {
  readonly k: 1;
  readonly name: string;
  readonly style: string | undefined;
}

/** `{d, date, long}` or `{d, time, short}`: the argument through Intl.DateTimeFormat. */
export interface DatePart {
  readonly k: 2;
  readonly name: string;
  readonly style: string | undefined;
  readonly time: boolean;
}

/** `{n, plural, =0 {none} one {# item} other {# items}}`, or `selectordinal`. */
export interface PluralPart {
  readonly k: 3;
  readonly name: string;
  readonly offset: number;
  readonly ordinal: boolean;
  /** `=n` branches, by n. */
  readonly exact: ReadonlyMap<number, Message> | undefined;
  /** Plural categories (`zero`, `one`, `two`, `few`, `many`, `other`). */
  readonly options: Readonly<Record<string, Message>>;
}

/** `{g, select, female {she} male {he} other {they}}`. */
export interface SelectPart {
  readonly k: 4;
  readonly name: string;
  readonly options: Readonly<Record<string, Message>>;
}

/** `#` in a plural branch: the plural's number, formatted. */
export interface PoundPart {
  readonly k: 5;
}

export type Part = string | ArgPart | NumberPart | DatePart | PluralPart | SelectPart | PoundPart;

/** A compiled message: plain text when it has no placeholder, else its parts. */
export type Message = string | readonly Part[];
