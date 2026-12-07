/**
 * @internal Building blocks for first-party bunavel packages (`@bunavel/testing`,
 * `@bunavel/microservices`). Not covered by semver; apps should import from '@bunavel/http'.
 */
export { bootstrap } from './bootstrap';
export { ApplicationContext } from './application/application-context';
export type { ContextHost } from './application/application.types';
export {
  registerMicroserviceHost,
  type HybridAppInternals,
  type MicroserviceHost,
} from './application/microservice-host';
