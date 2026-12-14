import { z } from 'zod';
import type { ToolSpec } from '../interfaces/chat-message.interface';

/** A tool the model can call. `execute` validates the model's input before running. */
export interface ChatTool {
  spec: ToolSpec;
  execute(userId: string, input: unknown): unknown;
}

/**
 * Builds a tool from a zod schema: the schema becomes the JSON Schema the model sees, and the
 * same schema checks the arguments the model sends back, which are never trusted as they are.
 */
export function defineTool<S extends z.ZodType>(
  name: string,
  description: string,
  schema: S,
  run: (userId: string, input: z.output<S>) => unknown,
): ChatTool {
  return {
    spec: { name, description, inputSchema: z.toJSONSchema(schema) as Record<string, unknown> },
    execute: (userId, input) => run(userId, schema.parse(input)),
  };
}
