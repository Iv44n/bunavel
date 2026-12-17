import { isModuleNotFound } from '@bunavel/core/internal';

/** How the app imports a package: `@bunavel/queue` ships as `bunavel/queue`. */
export const publicName = (pkg: string): string => pkg.replace(/^@bunavel\//, 'bunavel/');

/** Whether `error` says the package itself doesn't resolve (`bunavel/<name>` in a bundle). */
export const packageMissing = (error: unknown, pkg: string): boolean =>
  isModuleNotFound(error, pkg) || isModuleNotFound(error, publicName(pkg));

/**
 * Whether `error`, or its cause (a package's missing-peer error), says one of `sdk` doesn't
 * resolve: the package itself or a subpath of it (`inngest/bun`).
 */
export function sdkMissing(error: unknown, sdk: readonly string[]): boolean {
  const causes = [error, error instanceof Error ? error.cause : undefined];

  return causes.some((e) => {
    const { specifier } = (e ?? {}) as { specifier?: unknown };
    const subpath = (s: string) =>
      typeof specifier === 'string' &&
      specifier.startsWith(`${s}/`) &&
      isModuleNotFound(e, specifier);

    return sdk.some((s) => isModuleNotFound(e, s) || subpath(s));
  });
}

/**
 * The error for a package that doesn't load: not there at all (a bundle run without
 * node_modules); missing its own optional peers, `sdk`, named with the command to install them
 * since `bunavel` already brings the package; or failing for another reason, given as the cause.
 */
export function missing(pkg: string, module: string, error: unknown, sdk?: string[]): Error {
  const name = publicName(pkg);

  if (packageMissing(error, pkg))
    return new Error(`${name} is not installed; install bunavel and register ${module}`, {
      cause: error,
    });

  if (sdk && sdkMissing(error, sdk))
    return new Error(
      `${name} needs ${sdk.join(' and ')}: bun add ${sdk.join(' ')}, and register ${module}`,
      { cause: error },
    );

  const reason = error instanceof Error ? error.message : String(error);

  return new Error(`${name} failed to load: ${reason}`, { cause: error });
}
