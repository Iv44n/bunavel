/** The names replMode hoists from the input's declarations: `var a, b;` lines at the top. */
const HOISTED = /^var ([\w$, ]+);$/gm;
/** Where the wrapper returns the input's last value. */
const RESULT = /__proto__: null,\n\s*value: /g;

/** A `/` after one of these (or at the start) opens a regex literal rather than dividing. */
const BEFORE_REGEX = /[(,=:[!&|?{};+\-*%<>~^]$/;

/** The index just past the string, template or regex literal that opens at `start`. */
function skipLiteral(text: string, start: number): number {
  const quote = text[start]!;
  let inClass = false;

  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i]!;

    if (ch === '\\') i++;
    else if (quote === '/' && ch === '[') inClass = true;
    else if (quote === '/' && ch === ']') inClass = false;
    else if (ch === quote && !inClass) return i + 1;
  }

  return text.length;
}

/**
 * The left side of the first `=` at bracket depth 0 that is an assignment, if any. Quoted
 * strings, template literals and regex literals are skipped, so `"p=q"` holds no assignment.
 */
function assignmentTarget(expression: string): string | undefined {
  let depth = 0;

  for (let i = 0; i < expression.length; i++) {
    const ch = expression[i]!;

    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipLiteral(expression, i) - 1;
    } else if (ch === '/' && BEFORE_REGEX.test(expression.slice(0, i).trimEnd() || '(')) {
      i = skipLiteral(expression, i) - 1;
    } else if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    else if (ch === '\n' && depth === 0) return undefined;
    else if (
      ch === '=' &&
      depth === 0 &&
      expression[i + 1] !== '=' &&
      expression[i + 1] !== '>' &&
      !'=!<>+-*/%&|^?'.includes(expression[i - 1] ?? '')
    )
      return expression.slice(0, i).trim();
  }

  return undefined;
}

/**
 * Whether the input's last statement is a declaration (`const users = get(UsersService)`,
 * `class X {}`, `import ...`), read from Bun.Transpiler's replMode output: the returned value
 * is then an assignment to a name the transform hoisted. `const a = 1; a + 1` ends with an
 * expression, so it is not. The output shape is probed (Bun 1.5), not documented: anything
 * unrecognized counts as an expression, so the value is printed.
 *
 * Known limit: the transform hoists `let k = 1; k = 9` the same way, so a line that ends by
 * assigning to a name it declared itself prints nothing either.
 */
export function declaresLast(code: string): boolean {
  const hoisted = new Set(
    [...code.matchAll(HOISTED)].flatMap((m) => m[1]!.split(',').map((n) => n.trim())),
  );

  if (hoisted.size === 0) return false;

  const results = [...code.matchAll(RESULT)];
  const last = results.at(-1);

  if (!last) return false;

  const target = assignmentTarget(code.slice(last.index + last[0].length));

  if (target === undefined) return false;

  if (/^[\w$]+$/.test(target)) return hoisted.has(target);

  // A destructuring declaration: `{ p, q } = obj`, `[m, n] = arr`.
  return /^\{[\s\S]*\}$|^\[[\s\S]*\]$/.test(target);
}
