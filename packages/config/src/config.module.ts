import type { StandardSchemaV1 } from '@bunavel/core';
import { Module, type DynamicModule } from '@bunavel/core';
import type { Provider } from '@bunavel/core';

export type Env = Record<string, string | undefined>;

/**
 * A config class: an injection token whose instance type is the schema's
 * parsed output. `class AppConfig extends defineConfig(EnvSchema) {}`.
 */
export interface ConfigClass<T extends object = object> {
  new (): Readonly<T>;
  readonly schema: StandardSchemaV1;
  readonly namespace: string | undefined;
  readonly select: ((env: Env) => unknown) | undefined;
}

export interface DefineConfigOptions {
  /** Prefix for error paths (`db.url: ...`). */
  namespace?: string;
  /** Map raw env vars onto the schema's input shape. Default: the whole env. */
  select?: (env: Env) => unknown;
}

type Out<S extends StandardSchemaV1> =
  StandardSchemaV1.InferOutput<S> extends object ? StandardSchemaV1.InferOutput<S> : never;

export function defineConfig<S extends StandardSchemaV1>(
  schema: S,
  options: DefineConfigOptions = {},
): ConfigClass<Out<S>> {
  // Never instantiated: DI provides the validated, frozen object under this token.
  class Config {
    static readonly schema: StandardSchemaV1 = schema;
    static readonly namespace = options.namespace;
    static readonly select = options.select;
    constructor() {
      throw new Error(`${new.target.name} is a config token; inject it instead of constructing it`);
    }
  }
  return Config as unknown as ConfigClass<Out<S>>;
}

/** Shorthand for a namespaced config built from selected env vars. */
export function registerAs<S extends StandardSchemaV1>(
  namespace: string,
  schema: S,
  select: (env: Env) => unknown,
): ConfigClass<Out<S>> {
  return defineConfig(schema, { namespace, select });
}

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

function isFreezable(value: unknown): value is object {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return false;
  if (Array.isArray(value)) return true;
  // Only plain objects: typed arrays throw on freeze, and class instances (Date,
  // URL, Map, ...) keep internal state that freezing doesn't protect anyway.
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deepFreeze<T>(value: T): T {
  if (isFreezable(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

function issueKey(issue: StandardSchemaV1.Issue, namespace: string | undefined): string {
  const path = (issue.path ?? []).map((p) => String(typeof p === 'object' ? p.key : p)).join('.');
  if (namespace) return path ? `${namespace}.${path}` : namespace;
  return path || '(root)';
}

/**
 * Formats one validation issue for the boot error. The default uses the schema
 * library's own message. Zod 4 messages never include the input value, but
 * some libraries echo what they received; pass a formatter to redact.
 */
export type IssueFormatter = (key: string, issue: StandardSchemaV1.Issue) => string;

const defaultFormatIssue: IssueFormatter = (_key, issue) => issue.message;

export async function loadConfig<T extends object>(
  cls: ConfigClass<T>,
  env: Env,
  formatIssue: IssueFormatter = defaultFormatIssue,
): Promise<Readonly<T>> {
  const raw = cls.select ? cls.select(env) : { ...env };
  const result = await cls.schema['~standard'].validate(raw);
  if (result.issues) {
    throw new ConfigValidationError(
      cls.name,
      result.issues.map((issue) => {
        const key = issueKey(issue, cls.namespace);
        return { key, message: formatIssue(key, issue) };
      }),
    );
  }
  return deepFreeze(result.value as T);
}

export interface ConfigModuleOptions {
  /** Config classes to validate at boot and make injectable. */
  load: ConfigClass[];
  /** Source variables. Default `process.env` (Bun loads .env files automatically). */
  env?: Env;
  /** Default true: config is injectable in every module without importing. */
  global?: boolean;
  /** Customize (e.g. redact) each issue line in the boot error. */
  formatIssue?: IssueFormatter;
}

@Module({})
export class ConfigModule {
  static forRoot(options: ConfigModuleOptions): DynamicModule {
    const env = options.env ?? process.env;
    // One factory per class, so a testing override of one config skips its validation.
    const providers: Provider[] = options.load.map((cls) => ({
      provide: cls,
      useFactory: () => loadConfig(cls, env, options.formatIssue),
    }));
    return {
      module: ConfigModule,
      global: options.global ?? true,
      providers,
      exports: options.load,
    };
  }
}
