/**
 * @internal Building blocks for first-party bunavel packages (`@bunavel/testing`,
 * `@bunavel/microservices`, `@bunavel/graphql`). Not covered by semver; apps should import from '@bunavel/http'.
 */
export { bootstrap } from './bootstrap';
export { SHUTDOWN_CONTROLLER } from './shutdown/shutdown.constants';
export { ApplicationContext } from './application/application-context';
export type { ContextHost } from './application/application.types';
export {
  registerMicroserviceHost,
  type HybridAppInternals,
  type MicroserviceHost,
} from './application/microservice-host';
export { GlobalEnhancers } from './application/global-enhancers';
export { cancelsOnDisconnect } from './http/decorators/cancel-on-disconnect.decorator';
export { HeldScopes } from './http/compiler/held-scopes';
export { upgradeRaw } from './ws/raw-socket';
export { isUpgradeRoute, markUpgradeRoute } from './ws/upgrade-routes';
export type { RawSocketHandler, SocketData } from './ws/client';
export { originPolicy } from './ws/origin-policy';
export {
  appOfCall,
  setAppValidationMessageFormatter,
  validationMessage,
} from './http/exceptions/validation-messages';
export { SQL_ERROR_RESPONSES, warnLikelyBug } from './http/error-mapping/sql-errors';
export {
  blobResponse,
  conditionalStatus,
  fileHeaders,
  type FileHeaders,
} from './http/static/static-response';
export { toResponse } from './http/compiler/response';
