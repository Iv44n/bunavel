// Bun implements TC39 decorators but does not define Symbol.metadata, so
// `ctx.metadata` is never attached to the class. Polyfilling the symbol makes
// Bun's decorator runtime attach it (with prototype-chain inheritance).
(Symbol as { metadata?: symbol }).metadata ??= Symbol.for('Symbol.metadata');
