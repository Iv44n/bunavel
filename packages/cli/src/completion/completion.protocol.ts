/**
 * The protocol between the shell scripts and `bunavel __complete`, after cobra's `__complete`:
 * the script passes the words typed after `bunavel`, the one under the cursor last (empty for a
 * new word), and reads one candidate per line, `value` or `value<TAB>description`, then a last
 * line `:<directive>`. Candidates are already filtered by the current word's prefix.
 */

/** Bit flags of the directive line (cobra's values, so the shapes stay familiar). */
export const Directive = {
  /** Use the candidates; with none, the shell may fall back to file names. */
  Default: 0,
  /** Something went wrong: complete nothing. */
  Error: 1,
  /** Don't add a space after the candidate (it continues, like `--sourcemap=`). */
  NoSpace: 2,
  /** Never fall back to file names. */
  NoFileComp: 4,
  /** Complete folder names only. */
  FilterDirs: 16,
} as const;

export interface Candidate {
  value: string;
  /** Shown by zsh, fish and PowerShell; bash drops it. */
  description?: string;
}

export interface Completion {
  candidates: Candidate[];
  directive: number;
}

/** Candidates whose value starts with `prefix`, without duplicates. */
export function filterPrefix(candidates: Candidate[], prefix: string): Candidate[] {
  const seen = new Set<string>();

  return candidates.filter((c) => {
    if (!c.value.startsWith(prefix) || seen.has(c.value)) return false;

    seen.add(c.value);

    return true;
  });
}

/**
 * The lines `__complete` prints. Tabs and line breaks in a value or description would break the
 * format, so they become spaces; descriptions keep only their first line.
 */
export function formatCompletion({ candidates, directive }: Completion): string {
  const clean = (s: string) => s.replace(/[\t\r\n]+/g, ' ').trim();
  const lines = candidates
    .map(({ value, description }) => {
      const text = description === undefined ? '' : clean(description.split('\n')[0]!);
      const name = clean(value);

      return text && name ? `${name}\t${text}` : name;
    })
    .filter(Boolean);

  return [...lines, `:${directive}`].join('\n');
}
