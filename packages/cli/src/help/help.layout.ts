import { c } from '../utils/logger';

/** Splits `text` into lines of at most `width` characters, at spaces (a longer word gets its own line). */
export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];

  for (const block of text.split('\n')) {
    let line = '';

    for (const word of block.split(/\s+/).filter(Boolean)) {
      if (!line) line = word;
      else if (line.length + 1 + word.length <= width) line += ` ${word}`;
      else {
        lines.push(line);
        line = word;
      }
    }

    lines.push(line);
  }

  return lines;
}

/** Wraps a paragraph and indents every line. */
export function paragraph(text: string, width: number, indent = 0): string {
  const pad = ' '.repeat(indent);

  return wrap(text, Math.max(10, width - indent))
    .map((l) => (l ? pad + l : l))
    .join('\n');
}

/** The narrowest description column worth sharing a line with its term. */
const MIN_DESCRIPTION = 24;

/**
 * Two aligned columns: terms (coloured) on the left, descriptions wrapped to `width` on the right.
 * A term too long for the column puts its description on the next line; when the terminal is too
 * narrow for two columns, every description goes under its term.
 */
export function table(
  rows: [term: string, description: string][],
  width: number,
  paint: (s: string) => string = c.cyan,
  indent = 2,
): string {
  if (rows.length === 0) return '';

  const longest = Math.max(...rows.map(([term]) => term.length));
  const cap = Math.max(12, Math.floor((width - indent) * 0.4));
  const termWidth = Math.min(longest, cap);
  const column = indent + termWidth + 2;
  const stacked = width - column < MIN_DESCRIPTION;
  const descIndent = stacked ? indent + 4 : column;
  const descWidth = Math.max(10, width - descIndent);
  const pad = (n: number) => ' '.repeat(n);
  const out: string[] = [];

  for (const [term, description] of rows) {
    const lines = description ? wrap(description, descWidth) : [];
    const head = pad(indent) + paint(term);

    if (stacked || term.length > termWidth || lines.length === 0) {
      out.push(head);

      for (const line of lines) out.push(pad(descIndent) + line);
    } else {
      out.push(head + pad(column - indent - term.length) + lines[0]);

      for (const line of lines.slice(1)) out.push(pad(column) + line);
    }
  }

  return out.join('\n');
}

/** `Title:` then its body, or '' when the body is empty. */
export const section = (title: string, body: string) =>
  body ? `${c.bold(`${title}:`)}\n${body}` : '';
