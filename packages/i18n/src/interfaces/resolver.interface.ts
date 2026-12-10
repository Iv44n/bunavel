/**
 * The context of the call whose language is resolved: an HTTP `Context`, an `RpcContext`, a
 * `WsContext`. Resolvers read what they need from it (`query`, `headers`, `cookies`, `user`,
 * `data`) and return undefined when it lacks it.
 */
export type I18nCallContext = object;

/** Candidate languages, best first; undefined (or none matching) passes to the next resolver. */
export type ResolvedLanguages = string | readonly string[] | null | undefined;

/** Finds a call's language candidates. Synchronous: `t()` resolves lazily, on first use. */
export interface LanguageResolver {
  resolve(ctx: I18nCallContext): ResolvedLanguages;
}

/** A resolver, or a function doing the same. */
export type LanguageResolverLike = LanguageResolver | ((ctx: I18nCallContext) => ResolvedLanguages);
