/**
 * The error for a peer that doesn't load. `sdk`: the packages it needs itself (its own optional
 * peers), named with the command to install them, since `bunavel` already brings the package.
 */
export function missing(pkg: string, module: string, error: unknown, sdk?: string[]): Error {
  const install = sdk
    ? `${pkg} needs ${sdk.join(' and ')}: bun add ${sdk.join(' ')}, and register ${module}`
    : `${pkg} is not installed; install it and register ${module}`;

  return new Error(install, { cause: error });
}
