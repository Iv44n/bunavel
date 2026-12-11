import type { Formatters } from './formatters';
import type { Message, Part } from './message.types';

export type MessageArgs = Readonly<Record<string, unknown>>;

/** Hears of an argument a formatter couldn't take (an invalid date): rendered as text instead. */
export type BadArgument = (name: string, value: unknown, error: unknown) => void;

interface Run {
  readonly args: MessageArgs;
  readonly locale: string;
  readonly messageLang: string;
  readonly f: Formatters;
  readonly onBad: BadArgument | undefined;
}

/**
 * Renders a compiled message. `locale` formats numbers and dates (the locale the caller asked
 * for, `en-GB` even when the message is `en`'s), `messageLang` picks plural categories (the
 * language the message is written in). A missing argument renders as `{name}`, and one a
 * formatter rejects (an invalid date) as its text, so the gap shows and nothing throws.
 */
export function formatMessage(
  message: Message,
  args: MessageArgs | undefined,
  locale: string,
  messageLang: string,
  formatters: Formatters,
  onBad?: BadArgument,
): string {
  if (typeof message === 'string') return message;

  return render(
    message,
    { args: args ?? EMPTY, locale, messageLang, f: formatters, onBad },
    undefined,
  );
}

const EMPTY: MessageArgs = Object.freeze({});

function arg(r: Run, name: string): unknown {
  return Object.hasOwn(r.args, name) ? r.args[name] : undefined;
}

function render(parts: readonly Part[], r: Run, pound: number | undefined): string {
  let out = '';

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;

    if (typeof part === 'string') {
      out += part;
      continue;
    }

    if (part.k === 5) {
      out += pound === undefined ? '#' : r.f.count(r.locale, pound);
      continue;
    }

    const value = arg(r, part.name);

    switch (part.k) {
      case 0:
        out += value === undefined ? `{${part.name}}` : text(value);
        break;
      case 1:
        out +=
          value === undefined
            ? `{${part.name}}`
            : guarded(r, part.name, value, () =>
                r.f.number(r.locale, part.style).format(num(value)),
              );
        break;
      case 2:
        out +=
          value === undefined
            ? `{${part.name}}`
            : guarded(r, part.name, value, () =>
                r.f.date(r.locale, part.style, part.time).format(toDate(value)),
              );
        break;

      case 3: {
        if (value === undefined) {
          out += `{${part.name}}`;
          break;
        }

        const n = Number(num(value));
        const options = part.options;
        const category = r.f.category(r.messageLang, part.ordinal, n - part.offset);
        const branch =
          part.exact?.get(n) ??
          (Object.hasOwn(options, category) ? options[category]! : options.other!);

        out += sub(branch, r, n - part.offset);
        break;
      }

      case 4: {
        const key = value === undefined ? 'other' : String(value);
        const options = part.options;

        out += sub(Object.hasOwn(options, key) ? options[key]! : options.other!, r, pound);
        break;
      }
    }
  }

  return out;
}

function sub(branch: Message, r: Run, pound: number | undefined): string {
  return typeof branch === 'string' ? branch : render(branch, r, pound);
}

function guarded(r: Run, name: string, value: unknown, format: () => string): string {
  try {
    return format();
  } catch (error) {
    r.onBad?.(name, value, error);

    return text(value);
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : String(value);
}

function num(value: unknown): number | bigint {
  return typeof value === 'number' || typeof value === 'bigint' ? value : Number(value);
}

function toDate(value: unknown): Date | number {
  if (value instanceof Date || typeof value === 'number') return value;

  return new Date(value as string);
}
