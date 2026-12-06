import type { ApiResponseOptions } from '../interfaces/api-response-options.interface';
import type { ResponseStatus } from '../openapi.types';
import { add } from './helpers';

/** Document a response. On a controller, it applies to every route in it. */
export const ApiResponse = (options: ApiResponseOptions) =>
  add({ kind: 'response', value: { status: 200, ...options } });

const withStatus =
  (status: ResponseStatus) =>
  (options: Omit<ApiResponseOptions, 'status'> = {}) =>
    ApiResponse({ ...options, status });

export const ApiOkResponse = withStatus(200);
export const ApiCreatedResponse = withStatus(201);
export const ApiAcceptedResponse = withStatus(202);
export const ApiNoContentResponse = withStatus(204);
export const ApiBadRequestResponse = withStatus(400);
export const ApiUnauthorizedResponse = withStatus(401);
export const ApiForbiddenResponse = withStatus(403);
export const ApiNotFoundResponse = withStatus(404);
export const ApiConflictResponse = withStatus(409);
export const ApiUnprocessableEntityResponse = withStatus(422);
export const ApiTooManyRequestsResponse = withStatus(429);
export const ApiInternalServerErrorResponse = withStatus(500);
export const ApiDefaultResponse = withStatus('default');
