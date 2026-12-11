import type { StandardSchemaV1 } from '@bunavel/core';
import { currentCall, ownerOf, type AbortableCall } from '@bunavel/core/internal';
import type { ValidationIssue } from './validation.exception';

/** Where a failed value came from: an HTTP request part, a GraphQL field's arguments, or a message's data. */
export type ValidationSource = ValidationIssue['in'] | 'data';

/**
 * Rewrites the message of one validation issue (translates it, say): gets the issue as the
 * schema library reported it (a zod issue keeps its `code`, `minimum`, `origin`...) and
 * returns the message to answer with, or undefined to keep the library's.
 */
export type ValidationMessageFormatter = (
  issue: StandardSchemaV1.Issue,
  source: ValidationSource,
) => string | undefined;

// Formatters installed for one app (keyed by its container), and process-wide ones (newest
// last, each removed by its own remover).
const byApp = new WeakMap<object, ValidationMessageFormatter>();
const processWide: ValidationMessageFormatter[] = [];

/**
 * Installs a formatter every schema validation (HTTP routes, WebSocket and microservice
 * messages, GraphQL arguments) passes its issues through before building the
 * ValidationException, in every app of the process; an app's own formatter
 * (`I18nModule.forRoot({ validation: true })`) wins over it. The newest installed answers;
 * returns a function that removes this one.
 */
export function setValidationMessageFormatter(fn: ValidationMessageFormatter): () => void {
  processWide.push(fn);

  return () => {
    const at = processWide.lastIndexOf(fn);

    if (at !== -1) processWide.splice(at, 1);
  };
}

/**
 * @internal Installs `fn` for the app whose container is `app` only; returns its remover
 * (which removes it only if it is still the one installed).
 */
export function setAppValidationMessageFormatter(
  app: object,
  fn: ValidationMessageFormatter,
): () => void {
  byApp.set(app, fn);

  return () => {
    if (byApp.get(app) === fn) byApp.delete(app);
  };
}

/** @internal The app (its container) of the call `call` (default: the current one), if known. */
export function appOfCall(call: unknown = currentCall()): object | undefined {
  if (call === undefined || call === null) return undefined;

  const owner = ownerOf(call as AbortableCall) as { route?: { app?: object } };

  return owner.route?.app;
}

/** @internal The message to answer for `issue`: the app's formatter's, else a process-wide one's, else the library's. */
export function validationMessage(issue: StandardSchemaV1.Issue, source: ValidationSource): string {
  const app = appOfCall();
  const fn = (app && byApp.get(app)) || processWide.at(-1);

  if (fn === undefined) return issue.message;

  return fn(issue, source) ?? issue.message;
}
