import type { StandardSchemaV1 } from '@bunavel/core';
import type { ResponseSchema } from '../serialize/interfaces/response-schemas.interface';
import type { FilesSpec, Size } from '../upload/upload.interface';

export interface RouteSchemas {
  /** With `files`, validates the multipart text fields instead of a JSON body. */
  body?: StandardSchemaV1;
  query?: StandardSchemaV1;
  params?: StandardSchemaV1;
  headers?: StandardSchemaV1;
  /**
   * Multipart file fields, by name: `{ avatar: UploadedFile({ maxSize: '2mb' }) }`. The route then
   * requires `multipart/form-data` (415 otherwise) and fills `ctx.files`; `ctx.body` holds the
   * text fields.
   */
  files?: FilesSpec;
  /**
   * Largest request body this route reads, in bytes or `'10mb'` (413 past it). Defaults to what
   * the `files` rules add up to when they all set `maxSize` (and `maxCount`). It can only lower
   * the server's `maxRequestBodySize` (Bun's default 128 MB), which Bun enforces first.
   */
  maxBodySize?: Size;
  /**
   * What the route sends: one schema for every 2xx status with a body, or one per status
   * (`{ 200: User, 201: Created }`). The value the handler returns (after interceptors) runs
   * through the schema for the response's status and its output is sent, so a schema that
   * strips unknown keys (zod's `z.object()`) removes fields the client must not see. A value
   * that fails answers 500 and logs a ResponseValidationError. Raw bodies (a Response, a file,
   * bytes, a stream) and error responses are sent as they are.
   */
  response?: ResponseSchema;
}
