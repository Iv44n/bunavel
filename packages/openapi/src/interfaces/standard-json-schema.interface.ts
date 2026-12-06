/**
 * Minimal copy of the Standard JSON Schema v1 interface (https://standardschema.dev/json-schema),
 * copied rather than depended on, as the spec recommends. Zod 4.2+ schemas, ArkType 2.1.28+ and
 * Valibot (through `toStandardJsonSchema()`) implement it.
 */
export interface StandardJSONSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': StandardJSONSchemaV1.Props<Input, Output>;
}

export declare namespace StandardJSONSchemaV1 {
  interface Props<Input = unknown, Output = Input> {
    readonly version: 1;
    readonly vendor: string;
    readonly types?: { readonly input: Input; readonly output: Output } | undefined;
    readonly jsonSchema: Converter;
  }
  interface Converter {
    /** May throw if the schema (or the target) can't be represented. */
    readonly input: (options: Options) => Record<string, unknown>;
    readonly output: (options: Options) => Record<string, unknown>;
  }
  type Target = 'draft-2020-12' | 'draft-07' | 'openapi-3.0' | ({} & string);
  interface Options {
    readonly target: Target;
    readonly libraryOptions?: Record<string, unknown> | undefined;
  }
}
