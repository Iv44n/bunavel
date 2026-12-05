/**
 * @internal Building blocks for first-party bunavel packages (container,
 * metadata helpers, type utilities). Not covered by semver; apps should
 * import from '@bunavel/core'.
 */
export * from './core/metadata';
export * from './core/types';
export type * from './core/standard-schema';
export * from './di/container';
export * from './di/module';
export * from './di/tokens';
export * from './di/scope';
