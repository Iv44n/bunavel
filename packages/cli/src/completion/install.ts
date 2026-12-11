import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { CliError } from '../utils/logger';
import { installTarget, type Shell } from './shells';

export const INSTALL_MARKER = '# bunavel shell completion';

export interface InstallResult {
  /** Undefined when the file couldn't be determined: nothing was written. */
  file: string | undefined;
  line: string;
  /** False when the line was already there (or there was no file): nothing was written. */
  added: boolean;
}

/**
 * Appends the guarded completion line to the shell's startup file, once: a file that already has
 * the line is left alone. Appending (not rewriting) keeps a symlinked dotfile a symlink, and a
 * file with CRLF line endings gets CRLF.
 */
export async function installCompletion(
  shell: Shell,
  env: Record<string, string | undefined> = process.env,
): Promise<InstallResult> {
  const { file, line } = installTarget(shell, env);

  if (!file) return { file, line, added: false };

  try {
    const current = existsSync(file) ? await readFile(file, 'utf8') : '';

    if (current.split(/\r?\n/).some((l) => l.trim() === line)) return { file, line, added: false };

    const eol = current.includes('\r\n') ? '\r\n' : '\n';

    await mkdir(dirname(file), { recursive: true });
    const gap = current === '' ? '' : current.endsWith('\n') ? eol : eol + eol;

    await appendFile(file, `${gap}${INSTALL_MARKER}${eol}${line}${eol}`);

    return { file, line, added: true };
  } catch (error) {
    throw new CliError(`Couldn't update ${file}: ${(error as Error).message}`);
  }
}
