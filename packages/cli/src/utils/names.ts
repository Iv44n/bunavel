import { CliError } from './logger';

/** The casings a schematic needs, from a name argument such as `admin/user-roles`. */
export interface Names {
  /** `user-roles`: file and folder names. */
  kebab: string;
  /** `UserRoles`: class names. */
  pascal: string;
  /** `userRoles`: variables. */
  camel: string;
  /** `user.roles`: event names. */
  dotted: string;
  /** `UserRole` / `user-role`: one item of a resource. */
  singularPascal: string;
  singularKebab: string;
  singularCamel: string;
  /** Folders before the name (`admin`), relative. Empty for a plain name. */
  dirs: string[];
}

/** Splits `fooBar`, `foo-bar`, `foo_bar`, `Foo Bar` into lowercase words. */
export function words(input: string): string[] {
  return input
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

export const kebab = (input: string) => words(input).join('-');
export const pascal = (input: string) =>
  words(input)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join('');

export const camel = (input: string) => {
  const p = pascal(input);

  return p ? p[0]!.toLowerCase() + p.slice(1) : p;
};

/** English singular of the last word, good enough for resource names (`categories` → `category`). */
export function singular(input: string): string {
  const ws = words(input);
  const last = ws.at(-1);

  if (!last) return input;

  let s = last;

  if (/[^aeiou]ies$/.test(last)) s = last.slice(0, -3) + 'y';
  else if (/(s|x|z|ch|sh)es$/.test(last)) s = last.slice(0, -2);
  else if (/[^s]s$/.test(last)) s = last.slice(0, -1);

  return [...ws.slice(0, -1), s].join('-');
}

const RESERVED = new Set(['module', 'class', 'function', 'default', 'new', 'import', 'export']);

/** Parses and checks a name argument. Throws with a readable message for unusable names. */
export function parseName(raw: string, { allowReserved = false } = {}): Names {
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  const last = parts.pop();

  if (!last || !/^[a-zA-Z][a-zA-Z0-9_.\- ]*$/.test(last)) {
    throw new CliError(
      `Invalid name "${raw}": use letters, digits and dashes, starting with a letter.`,
    );
  }

  if (parts.some((p) => p === '..' || p === '.')) {
    throw new CliError(`Invalid name "${raw}": "." and ".." segments aren't allowed.`);
  }

  const k = kebab(last);

  if (!allowReserved && RESERVED.has(k)) throw new CliError(`"${raw}" is a reserved name.`);

  const sk = singular(k);

  return {
    kebab: k,
    pascal: pascal(k),
    camel: camel(k),
    dotted: words(k).join('.'),
    singularKebab: sk,
    singularPascal: pascal(sk),
    singularCamel: camel(sk),
    dirs: parts.map(kebab),
  };
}
