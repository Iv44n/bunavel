import type { GraphQLResolveInfo } from 'graphql';
import { versionInfo } from './peers';

/*
 * What differs between graphql-js 16 and 17 for bunavel. Features are detected on the
 * installed copy; only the supported range is checked by version.
 */

/** The oldest graphql 16 supported: 16.8.1 fixed CVE-2023-26144 (a validation DoS). */
const FLOOR_16 = { minor: 8, patch: 1 };

/** What is wrong with a graphql-js version: fatal outside 16 and 17, a warning below 16.8.1. */
export function versionProblem(info: {
  major: number;
  minor: number;
  patch: number;
}): { fatal: boolean; message: string } | undefined {
  const { major, minor, patch } = info;
  const v = `${major}.${minor}.${patch}`;

  if (major !== 16 && major !== 17)
    return {
      fatal: true,
      message: `bunavel/graphql needs graphql 16 (16.8.1 or later) or 17; ${v} is installed`,
    };

  if (
    major === 16 &&
    (minor < FLOOR_16.minor || (minor === FLOOR_16.minor && patch < FLOOR_16.patch))
  )
    return {
      fatal: false,
      message: `graphql ${v} is installed: upgrade to 16.8.1 or later (CVE-2023-26144, a denial of service in validation)`,
    };

  return undefined;
}

let checked = false;

/** Checks the installed graphql-js once: throws outside 16 and 17, warns below 16.8.1. */
export function checkGraphQLVersion(): void {
  if (checked) return;

  const problem = versionProblem(versionInfo);

  if (problem?.fatal) throw new Error(problem.message);

  checked = true;

  if (problem) console.warn(`[bunavel] ${problem.message}`);
}

/**
 * graphql-js' own signal for the operation (17's `info.getAbortSignal()`): it aborts when the
 * `abortSignal` passed to execute or subscribe does. graphql 16 has none: undefined.
 */
export function executionSignal(info: GraphQLResolveInfo): AbortSignal | undefined {
  return (
    info as GraphQLResolveInfo & { getAbortSignal?: () => AbortSignal | undefined }
  ).getAbortSignal?.();
}

/**
 * graphql-js' own variable-error headers, before the message of the error they wrap:
 * 16's `Variable "$at" got invalid value <the value>[ at "at.when"]; ` and
 * 17's `Variable "$at" has invalid value[ at .when]: `.
 */
const HEADER_16 = /^(Variable "\$[^"]+" got invalid value) ([\s\S]*); $/;
const HEADER_17 = /^Variable "\$[^"]+" has invalid value(?: at [^:]*)?: $/;

/** Where a message quotes the value that failed (graphql-js 16 and 17 wordings). */
const QUOTES: Array<[RegExp, string]> = [
  // `...; found: "bad".`, `..., found: { inner: ... }.` (17)
  [/[;,] found: [\s\S]*$/, '.'],
  // `Int cannot represent non-integer value: "abc"`, `String cannot represent a non string value: 1`
  [/( cannot represent [^:]*value): [\s\S]*$/, '$1'],
  // `Value "GREEN" does not exist in "Color" enum.`
  [/^Value [\s\S]* (does not exist in "[^"]*" enum\.)/, 'Value $1'],
];

/**
 * A graphql-js variable error's message without the value it quotes: client input, maybe
 * large. The path into the variable stays. `cause` is the message of the error it wraps,
 * which both versions append to their header. Undefined for any other message (a
 * validation rule's own, say) and when nothing was quoted.
 */
export function withoutEchoedValue(message: string, cause: string | undefined): string | undefined {
  if (cause === undefined || !message.endsWith(cause)) return undefined;

  let header = message.slice(0, message.length - cause.length);
  const old = HEADER_16.exec(header);

  if (old) {
    // The path into the variable, when the invalid value is nested: ` at "at.when"`.
    const at = / at "[^"\\]*"$/.exec(old[2]!)?.[0] ?? '';

    header = `${old[1]}${at}; `;
  } else if (!HEADER_17.test(header)) return undefined;

  let reason = cause;

  for (const [quote, replacement] of QUOTES) reason = reason.replace(quote, replacement);

  const out = header + reason;

  return out === message ? undefined : out;
}
