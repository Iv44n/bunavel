/** True for `class` syntax (not `classify(ctx) {}` or `classCtx => ...`). */
export function isClass(fn: Function): boolean {
  return /^class[\s{]/.test(Function.prototype.toString.call(fn));
}
