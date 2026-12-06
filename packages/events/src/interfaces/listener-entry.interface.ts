import type { Fn, Key } from '../events.types';

export interface Registration {
  readonly fn: Function;
  readonly once: boolean;
  /** A `once` listener was called; removing one only applies from the next emit. */
  consumed: boolean;
  readonly entries: Entry[];
}

export interface Entry {
  readonly event: Key;
  readonly fn: Fn;
  readonly label: string;
  readonly async: boolean;
  readonly suppressErrors: boolean;
  /** Global dispatch order: appended listeners count up, prepended ones count down. */
  readonly order: number;
  /** Pattern segments, when the name has a wildcard segment. */
  readonly segments: readonly string[] | undefined;
  readonly reg: Registration;
}
