import type { StandardSchemaV1 } from '@bunavel/core';

export type Env = Record<string, string | undefined>;

export type Out<S extends StandardSchemaV1> =
  StandardSchemaV1.InferOutput<S> extends object ? StandardSchemaV1.InferOutput<S> : never;

/**
 * Formats one validation issue for the boot error. The default uses the schema
 * library's own message. Zod 4 messages never include the input value, but
 * some libraries echo what they received; pass a formatter to redact.
 */
export type IssueFormatter = (key: string, issue: StandardSchemaV1.Issue) => string;
