/**
 * Holds shutdown back before the onModuleDestroy phase, while everything is still open and
 * the server still serves (e.g. a pre-stop delay so load balancers drain). Hooks run
 * concurrently, not in construction order, and shutdown awaits them all, so the wait comes
 * before every module's onModuleDestroy whatever the import order. Not in Nest. To react at
 * once instead, listen to `SHUTDOWN_SIGNAL`.
 */
export interface BeforeShutdown {
  beforeShutdown(signal?: string): unknown;
}
export interface OnModuleDestroy {
  onModuleDestroy(): unknown;
}
export interface BeforeApplicationShutdown {
  beforeApplicationShutdown(signal?: string): unknown;
}
export interface OnApplicationShutdown {
  onApplicationShutdown(signal?: string): unknown;
}
