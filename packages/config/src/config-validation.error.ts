export class ConfigValidationError extends Error {
  constructor(
    readonly config: string,
    readonly issues: ReadonlyArray<{ key: string; message: string }>,
    options: ErrorOptions & { message?: string } = {},
  ) {
    // Keys and reasons only. Values are not added here; see IssueFormatter for
    // schema libraries whose messages echo the input.
    super(
      options.message ??
        `Invalid configuration for ${config}:\n${issues.map((i) => `  ${i.key}: ${i.message}`).join('\n')}`,
      options,
    );
    this.name = 'ConfigValidationError';
  }

  /** @internal */
  static join(
    errors: readonly ConfigValidationError[],
    options: ErrorOptions,
  ): ConfigValidationError {
    return new ConfigValidationError(
      errors.map((e) => e.config).join(', '),
      errors.flatMap((e) => e.issues),
      { ...options, message: errors.map((e) => e.message).join('\n') },
    );
  }
}
