import type { StandardSchemaV1 } from '@bunavel/core';
import { ConfigValidationError } from './config-validation.error';
import type { Env, IssueFormatter } from './config.types';
import type { ConfigClass } from './interfaces/config-class.interface';

function isFreezable(value: unknown): value is object {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return false;

  if (Array.isArray(value)) return true;

  // Only plain objects: typed arrays throw on freeze, and class instances (Date,
  // URL, Map, ...) keep internal state that freezing doesn't protect anyway.
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
}

function deepFreeze<T>(value: T): T {
  if (isFreezable(value)) {
    Object.freeze(value);

    for (const v of Object.values(value)) deepFreeze(v);
  }

  return value;
}

function issueKey(issue: StandardSchemaV1.Issue, namespace: string | undefined): string {
  const path = (issue.path ?? []).map((p) => String(typeof p === 'object' ? p.key : p)).join('.');

  if (namespace) return path ? `${namespace}.${path}` : namespace;

  return path || '(root)';
}

const defaultFormatIssue: IssueFormatter = (_key, issue) => issue.message;

export async function loadConfig<T extends object>(
  cls: ConfigClass<T>,
  env: Env,
  formatIssue: IssueFormatter = defaultFormatIssue,
): Promise<Readonly<T>> {
  const raw = cls.select ? cls.select(env) : { ...env };
  const result = await cls.schema['~standard'].validate(raw);

  if (result.issues) {
    throw new ConfigValidationError(
      cls.name,
      result.issues.map((issue) => {
        const key = issueKey(issue, cls.namespace);

        return { key, message: formatIssue(key, issue) };
      }),
    );
  }

  return deepFreeze(result.value as T);
}
