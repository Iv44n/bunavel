import type { StandardSchemaV1 } from '@bunavel/core';

export function formatIssues(issues: ReadonlyArray<StandardSchemaV1.Issue>): string {
  return issues
    .map((issue) => {
      const path = (issue.path ?? [])
        .map((p) => String(typeof p === 'object' ? p.key : p))
        .join('.');

      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join('; ');
}
