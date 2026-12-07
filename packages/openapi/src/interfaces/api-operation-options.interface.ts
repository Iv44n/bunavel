export interface ApiOperationOptions {
  summary?: string;
  description?: string;
  /** Default: `${Controller}_${method}`, or the `operationIdFactory` option. */
  operationId?: string;
  deprecated?: boolean;
  /** Added to the controller's @ApiTags(). */
  tags?: string[];
  externalDocs?: { url: string; description?: string };
}
