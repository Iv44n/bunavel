import { Injectable } from 'bunavel';
import { z } from 'zod';
import type {
  PromptDefinition,
  ResourceDefinition,
  ResourceTemplateDefinition,
  TextResourceContents,
  ToolDefinition,
  ToolResult,
} from './interfaces/mcp.interfaces';
import { ErrorCode, McpError } from './json-rpc';
import { matchTemplate } from './utils/uri-template';

/** Thrown by a tool for an error the model should see and can act on (`isError: true`). */
export class ToolError extends Error {}

interface RegisteredTool {
  spec: Record<string, unknown>;
  call(args: unknown): Promise<ToolResult>;
}

interface RegisteredPrompt {
  spec: Record<string, unknown>;
  get(args: unknown): ReturnType<PromptDefinition['get']>;
}

/** What a client sends is described as zod's input; what a tool returns, as its output. */
const jsonSchema = (schema: z.ZodType, io: 'input' | 'output') => z.toJSONSchema(schema, { io });

/**
 * What the server offers: tools, resources and prompts. Feature modules add theirs at startup
 * (see `HelpdeskMcp`); `McpServer` lists and runs them. Every entry is validated here, so
 * features only see arguments that match their schemas.
 */
@Injectable()
export class McpRegistry {
  private readonly tools = new Map<string, RegisteredTool>();
  private readonly resources = new Map<string, ResourceDefinition>();
  private readonly templates: ResourceTemplateDefinition[] = [];
  private readonly prompts = new Map<string, RegisteredPrompt>();

  tool<S extends z.ZodObject>(def: ToolDefinition<S>): void {
    const { name, title, description, annotations } = def;

    this.tools.set(name, {
      spec: {
        name,
        title,
        description,
        inputSchema: jsonSchema(def.input, 'input'),
        outputSchema: def.output && jsonSchema(def.output, 'output'),
        annotations,
      },
      call: async (args) => {
        const input = def.input.safeParse(args ?? {});

        // Bad arguments are a tool execution error: the model can read it and retry.
        if (!input.success) return errorResult(z.prettifyError(input.error));

        try {
          const result = await def.run(input.data);

          // A declared output schema is a promise to the client: check the tool keeps it.
          if (
            def.output &&
            !result.isError &&
            !def.output.safeParse(result.structuredContent).success
          ) {
            throw new Error(`structuredContent of ${name} does not match its outputSchema`);
          }

          return result;
        } catch (error) {
          if (error instanceof ToolError) return errorResult(error.message);

          console.error(`[mcp] tool ${name} failed:`, error);

          return errorResult('Internal error');
        }
      },
    });
  }

  resource(def: ResourceDefinition): void {
    this.resources.set(def.uri, def);
  }

  resourceTemplate(def: ResourceTemplateDefinition): void {
    this.templates.push(def);
  }

  prompt<S extends z.ZodObject>(def: PromptDefinition<S>): void {
    const { name, title, description } = def;
    const args = Object.entries(def.args.shape).map(([argName, schema]) => ({
      name: argName,
      description: (schema as z.ZodType).description,
      required: !(schema as z.ZodType).safeParse(undefined).success,
    }));

    this.prompts.set(name, {
      spec: { name, title, description, arguments: args },
      get: (raw) => {
        const parsed = def.args.safeParse(raw ?? {});

        if (!parsed.success) {
          throw new McpError(ErrorCode.InvalidParams, z.prettifyError(parsed.error));
        }

        return def.get(parsed.data);
      },
    });
  }

  listTools() {
    return [...this.tools.values()].map((tool) => tool.spec);
  }

  callTool(name: string, args: unknown): Promise<ToolResult> {
    const tool = this.tools.get(name);

    if (!tool) throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${name}`);

    return tool.call(args);
  }

  listResources() {
    const fixed = [...this.resources.values()].map(
      ({ uri, name, title, description, mimeType }) => ({
        uri,
        name,
        title,
        description,
        mimeType,
      }),
    );
    const listed = this.templates.flatMap((t) =>
      t.list().map((r) => ({ ...r, mimeType: t.mimeType })),
    );

    return [...fixed, ...listed];
  }

  listResourceTemplates() {
    return this.templates.map(({ uriTemplate, name, title, description, mimeType }) => ({
      uriTemplate,
      name,
      title,
      description,
      mimeType,
    }));
  }

  readResource(uri: string): TextResourceContents {
    const fixed = this.resources.get(uri);

    if (fixed) return fixed.read();

    for (const template of this.templates) {
      const vars = matchTemplate(template.uriTemplate, uri);
      const contents = vars && template.read(vars);

      if (contents) return contents;
    }

    throw new McpError(ErrorCode.InvalidParams, 'Resource not found', { uri });
  }

  listPrompts() {
    return [...this.prompts.values()].map((prompt) => prompt.spec);
  }

  getPrompt(name: string, args: unknown) {
    const prompt = this.prompts.get(name);

    if (!prompt) throw new McpError(ErrorCode.InvalidParams, `Unknown prompt: ${name}`);

    return prompt.get(args);
  }
}

function errorResult(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}
