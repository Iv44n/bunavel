import { ownerOf, type AbortableCall } from '@bunavel/core/internal';

type GraphQLCall = { getType(): string; http?: object };

const isGraphQL = (owner: object): owner is GraphQLCall =>
  typeof (owner as Partial<GraphQLCall>).getType === 'function' &&
  (owner as GraphQLCall).getType() === 'graphql';

/**
 * What a call's language is kept under: the call's context (an interceptor's attempt counts
 * as its call), except a GraphQL resolver's, which is its request's HTTP Context. graphql-js
 * builds a context per field, so keying on the request resolves once per request and makes
 * setLanguage() in one resolver (or a guard, or middleware) cover the rest, DataLoader
 * batches included.
 */
export function callKey(call: object): object {
  const owner = ownerOf(call as AbortableCall) as object;

  return isGraphQL(owner) && owner.http !== undefined ? owner.http : owner;
}
