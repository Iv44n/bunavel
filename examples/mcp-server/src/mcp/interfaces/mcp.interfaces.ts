import type { z } from 'zod';

export interface TextResourceContents {
  uri: string;
  mimeType: string;
  text: string;
}

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'resource_link'; uri: string; name: string; mimeType?: string }
  | { type: 'resource'; resource: TextResourceContents };

export interface ToolResult {
  content: ContentBlock[];
  structuredContent?: unknown;
  isError?: boolean;
  /** Metadata of the tool's own; the server adds its `serverInfo` next to it. */
  _meta?: Record<string, unknown>;
}

export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
}

/** A tool: its zod input schema is both the advertised JSON Schema and the argument check. */
export interface ToolDefinition<S extends z.ZodObject = z.ZodObject> {
  name: string;
  title?: string;
  description: string;
  input: S;
  /** When set, `run` must return `structuredContent` that matches it. */
  output?: z.ZodType;
  annotations?: ToolAnnotations;
  run(input: z.output<S>): ToolResult | Promise<ToolResult>;
}

/** A resource with a fixed URI. */
export interface ResourceDefinition {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType: string;
  read(): TextResourceContents;
}

/** A family of resources under one URI template, such as `helpdesk://tickets/{id}`. */
export interface ResourceTemplateDefinition {
  uriTemplate: string;
  name: string;
  title?: string;
  description?: string;
  mimeType: string;
  /** The concrete resources to show in `resources/list`. */
  list(): { uri: string; name: string; title?: string }[];
  /** The resource for the template's variables, or undefined when there is none. */
  read(vars: Record<string, string>): TextResourceContents | undefined;
}

export interface PromptMessage {
  role: 'user' | 'assistant';
  content: ContentBlock;
}

/** A prompt: its arguments are the keys of a zod object of strings. */
export interface PromptDefinition<S extends z.ZodObject = z.ZodObject> {
  name: string;
  title?: string;
  description: string;
  args: S;
  get(args: z.output<S>): { description?: string; messages: PromptMessage[] };
}
