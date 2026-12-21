const transpilers = {
  ts: new Bun.Transpiler({ loader: 'ts' }),
  tsx: new Bun.Transpiler({ loader: 'tsx' }),
};

/**
 * A source file as JavaScript, from Bun's transpiler: comments and types gone, so a
 * commented-out `class Foo` doesn't count, whatever regex literals or strings surround it. A file
 * that doesn't parse is returned as it is (it may still be worth importing).
 */
export function codeOf(source: string, file: string): string {
  try {
    return transpilers[file.endsWith('.tsx') ? 'tsx' : 'ts'].transformSync(source);
  } catch {
    return source;
  }
}
