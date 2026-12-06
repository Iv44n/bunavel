import { enhancer } from './enhancer.decorator';

/** Attach arbitrary metadata, readable by guards via `ctx.route.metadata.get(key)`. */
export const SetMetadata = <V>(key: unknown, value: V) => enhancer('metadata', [[key, value]]);
