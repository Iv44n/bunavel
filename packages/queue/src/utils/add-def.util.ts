import { ownList } from '@bunavel/core/internal';

/**
 * Record a method decorator's entry. Static and #private methods are refused: handlers are
 * called by name on an instance, so they would boot and then fail every job. An override that
 * is decorated again replaces the parent's entries for that method (it is looked up on the
 * instance, so keeping both would run it twice); entries stacked on one class all stay.
 */
export function addDef<T extends { key: string | symbol; owner: object }>(
  decorator: string,
  ctx: Pick<ClassMethodDecoratorContext, 'static' | 'private' | 'name' | 'metadata'>,
  key: symbol,
  def: T,
): void {
  if (ctx.static || ctx.private)
    throw new TypeError(
      `${decorator} can't be used on ${ctx.static ? 'static' : 'private'} method ${String(ctx.name)}: ` +
        'handlers are public instance methods',
    );

  const defs = ownList<T>(ctx.metadata, key);

  for (let i = defs.length - 1; i >= 0; i--) {
    const d = defs[i]!;

    if (d.key === ctx.name && d.owner !== ctx.metadata) defs.splice(i, 1);
  }

  defs.push(def);
}
