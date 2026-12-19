import type { StandardSchemaV1 } from '@bunavel/core';

/** Response schemas by status code: `{ 200: User, 201: CreatedUser }`. */
export type ResponseSchemaMap = Readonly<Partial<Record<number, StandardSchemaV1>>>;

/**
 * What a route's `response` (or `@Serialize()`) takes: one schema for every success status
 * (2xx with a body), or a schema per status code. The handler's return value runs through the
 * schema chosen by the response's status, and the schema's output is what gets sent.
 */
export type ResponseSchema = StandardSchemaV1 | ResponseSchemaMap;

/** One problem a response schema found. */
export type ResponseIssue = {
  /** Dotted path inside the response body; '' for the body itself. */
  path: string;
  message: string;
};
