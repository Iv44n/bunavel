import type { ApiBodyOptions } from './api-body-options.interface';
import type { ApiOperationOptions } from './api-operation-options.interface';
import type { ApiParameterOptions } from './api-parameter-options.interface';
import type { ApiResponseOptions } from './api-response-options.interface';
import type { ParameterObject, SecurityRequirementObject } from './open-api-spec.interface';

export type OpenApiMeta =
  | { kind: 'tags'; value: string[] }
  | { kind: 'operation'; value: ApiOperationOptions }
  | { kind: 'response'; value: ApiResponseOptions }
  | { kind: 'body'; value: ApiBodyOptions }
  | { kind: 'parameter'; value: ApiParameterOptions & { in: ParameterObject['in'] } }
  | { kind: 'security'; value: SecurityRequirementObject; bearer?: boolean }
  | { kind: 'exclude'; value: true };

export type OpenApiEntry = OpenApiMeta & {
  /** undefined: declared on the class. */
  key: string | symbol | undefined;
};
