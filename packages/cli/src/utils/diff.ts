type Op = { kind: ' ' | '-' | '+'; line: string };

/** Line diff by longest common subsequence. Files the CLI edits are small, so O(n·m) is fine. */
function diffLines(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;

  if (n * m > 4_000_000) {
    return [
      ...a.map((line) => ({ kind: '-' as const, line })),
      ...b.map((line) => ({ kind: '+' as const, line })),
    ];
  }

  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));

  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] =
        a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }

  const ops: Op[] = [];
  let i = 0;
  let j = 0;

  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ kind: ' ', line: a[i]! });
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) ops.push({ kind: '-', line: a[i++]! });
    else ops.push({ kind: '+', line: b[j++]! });
  }

  while (i < n) ops.push({ kind: '-', line: a[i++]! });

  while (j < m) ops.push({ kind: '+', line: b[j++]! });

  return ops;
}

/** A unified diff (`--- a/x`, `+++ b/x`, `@@` hunks with `context` lines around each change). */
export function unifiedDiff(path: string, before: string, after: string, context = 2): string {
  const ops = diffLines(before.split('\n'), after.split('\n'));
  const changed = ops.map((op, i) => (op.kind === ' ' ? -1 : i)).filter((i) => i >= 0);

  if (changed.length === 0) return '';

  const out = [`--- a/${path}`, `+++ b/${path}`];
  let k = 0;

  while (k < changed.length) {
    const start = Math.max(0, changed[k]! - context);
    let end = Math.min(ops.length - 1, changed[k]! + context);

    while (k + 1 < changed.length && changed[k + 1]! - context <= end + 1) {
      k++;
      end = Math.min(ops.length - 1, changed[k]! + context);
    }

    let aLine = 1;
    let bLine = 1;

    for (let i = 0; i < start; i++) {
      if (ops[i]!.kind !== '+') aLine++;

      if (ops[i]!.kind !== '-') bLine++;
    }

    const hunk = ops.slice(start, end + 1);
    const aCount = hunk.filter((op) => op.kind !== '+').length;
    const bCount = hunk.filter((op) => op.kind !== '-').length;

    out.push(`@@ -${aLine},${aCount} +${bLine},${bCount} @@`);

    for (const op of hunk) out.push(op.kind + op.line);

    k++;
  }

  return out.join('\n');
}
