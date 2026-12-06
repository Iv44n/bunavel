export class ConfigValidationError extends Error {
  constructor(
    readonly config: string,
    readonly issues: ReadonlyArray<{ key: string; message: string }>,
  ) {
    // Keys and reasons only. Values are not added here; see IssueFormatter for
    // schema libraries whose messages echo the input.
    super(
      `Invalid configuration for ${config}:\n${issues.map((i) => `  ${i.key}: ${i.message}`).join('\n')}`,
    );
    this.name = 'ConfigValidationError';
  }
}
