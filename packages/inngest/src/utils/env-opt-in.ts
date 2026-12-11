/** Opt in only on an explicit `true`/`1`; anything else (unset, "", "yes", "false") is false. */
export function envOptIn(value: string | undefined): boolean {
  const v = value?.trim().toLowerCase();

  return v === 'true' || v === '1';
}
