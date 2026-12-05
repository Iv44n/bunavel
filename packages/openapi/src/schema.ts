import type { StandardSchemaV1 } from '@bunavel/core';
import type {
  JsonSchema,
  SchemaConverter,
  SchemaIO,
  SchemaLike,
  StandardJSONSchemaV1,
} from './types';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Has a Standard Schema or Standard JSON Schema `~standard` property. */
export function isStandard(value: unknown): value is StandardSchemaV1 | StandardJSONSchemaV1 {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    isRecord((value as { '~standard'?: unknown })['~standard'])
  );
}

/** Implements Standard JSON Schema (`~standard.jsonSchema.input/output`). */
export function hasJsonSchema(value: unknown): value is StandardJSONSchemaV1 {
  if (!isStandard(value)) return false;
  const converter = (value['~standard'] as { jsonSchema?: unknown }).jsonSchema;
  return (
    isRecord(converter) &&
    typeof converter.input === 'function' &&
    typeof converter.output === 'function'
  );
}

export class SchemaConversionError extends Error {}

/**
 * JSON Schema 2020-12 (OpenAPI 3.1's dialect) for a schema: the user's converter first, then
 * Standard JSON Schema. Raw JSON Schema objects pass through. Throws SchemaConversionError
 * when nothing can convert it (the caller decides how loud to be).
 */
export function toJsonSchema(
  schema: SchemaLike,
  io: SchemaIO,
  converter: SchemaConverter | undefined,
  libraryOptions: Record<string, unknown> | undefined,
): JsonSchema {
  if (!isStandard(schema)) return schema;
  const custom = converter?.(schema, { io });
  if (custom !== undefined) return custom;
  if (!hasJsonSchema(schema)) {
    throw new SchemaConversionError(
      `a '${schema['~standard'].vendor}' schema has no Standard JSON Schema support ` +
        '(~standard.jsonSchema); pass a schemaConverter for it',
    );
  }
  try {
    return schema['~standard'].jsonSchema[io]({ target: 'draft-2020-12', libraryOptions });
  } catch (error) {
    throw new SchemaConversionError(
      `${schema['~standard'].vendor} could not describe the ${io}: ${(error as Error).message}`,
    );
  }
}

const COMPONENT_NAME = /^[\w.-]+$/;
/** '#/$defs/Name' or '#/definitions/Name', optionally followed by a pointer into it. */
const LOCAL_DEF = /^#\/(?:\$defs|definitions)\/([^/]+)(.*)$/;
/** The converted schema's own root, as a def, when it has to be hoisted (can't clash: has NUL). */
const ROOT = '\u0000root';

function decodePointer(token: string): string {
  let decoded = token;
  try {
    decoded = decodeURIComponent(token);
  } catch {
    // Not percent-encoded after all.
  }
  return decoded.replaceAll('~1', '/').replaceAll('~0', '~');
}

function sanitize(name: string): string {
  const clean = name.replaceAll(/[^\w.-]/g, '_');
  return COMPONENT_NAME.test(clean) ? clean : 'Schema';
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Copy `value`, replacing every `$ref` string with `rewrite(ref)`. */
function mapRefs(value: unknown, rewrite: (ref: string) => string): unknown {
  if (Array.isArray(value)) return value.map((v) => mapRefs(v, rewrite));
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = k === '$ref' && typeof v === 'string' ? rewrite(v) : mapRefs(v, rewrite);
  }
  return out;
}

function anyRef(value: unknown, test: (ref: string) => boolean): boolean {
  if (Array.isArray(value)) return value.some((v) => anyRef(v, test));
  if (!isRecord(value)) return false;
  return Object.entries(value).some(([k, v]) =>
    k === '$ref' && typeof v === 'string' ? test(v) : anyRef(v, test),
  );
}

/** A pointer into the converted schema's root ('#', '#/properties/a'): not a def or a component. */
const isRootPointer = (ref: string) =>
  ref === '#' || (ref.startsWith('#/') && !LOCAL_DEF.test(ref) && !ref.startsWith('#/components/'));

/**
 * Collects `components.schemas`. A converted schema's local `$defs` (named schemas, such as
 * zod's `.meta({ id })`) are hoisted into components and their `#/$defs/...` refs rewritten:
 * inside an OpenAPI document, `#` is the document, not the schema. A schema that points at
 * its own root ('#', from recursion) is hoisted as well. The same name with a different shape
 * (input vs output, two libraries) gets a distinct name.
 */
export class SchemaRegistry {
  readonly schemas: Record<string, JsonSchema> = {};
  /** Structural key (see add()) → component name. */
  private readonly byKey = new Map<string, string>();
  private readonly taken = new Set<string>();

  constructor(initial: Record<string, JsonSchema> = {}) {
    for (const [name, schema] of Object.entries(initial)) {
      this.schemas[name] = schema;
      this.taken.add(name);
    }
  }

  /** The first free name: `preferred`, then `NameOutput` for an output shape, then `Name2`... */
  private freeName(preferred: string, io: SchemaIO): string {
    if (!this.taken.has(preferred)) return preferred;
    if (io === 'output' && !this.taken.has(`${preferred}Output`)) return `${preferred}Output`;
    let n = 2;
    while (this.taken.has(`${preferred}${n}`)) n++;
    return `${preferred}${n}`;
  }

  /**
   * Register a converted schema: returns it with `$defs` hoisted (a `$ref` when the schema's
   * root had to be hoisted). `hint` names anonymous schemas that have to be hoisted.
   *
   * A def is identified by its name plus the bodies of every def it reaches, with refs
   * written by their original names. That key doesn't depend on the names chosen for other
   * defs, so a recursive or deeply nested schema used many times maps to one component per
   * distinct shape, and names are chosen in one pass.
   */
  add(json: JsonSchema, io: SchemaIO, hint: string): JsonSchema {
    const { $schema: _dialect, $defs, definitions, ...root } = json;
    const defs = new Map<string, unknown>();
    for (const source of [definitions, $defs]) {
      if (!isRecord(source)) continue;
      for (const [name, body] of Object.entries(source)) if (isRecord(body)) defs.set(name, body);
    }
    // The root itself, or a def, points at the root ('#'): hoist the root so the ref resolves.
    if ([root, ...defs.values()].some((v) => anyRef(v, isRootPointer))) defs.set(ROOT, root);

    /** Where a ref points: [def, pointer inside it]; undefined for anything else. */
    const target = (ref: string): [string, string] | undefined => {
      const local = LOCAL_DEF.exec(ref);
      if (local) {
        const name = decodePointer(local[1]!);
        if (defs.has(name)) return [name, local[2]!];
      }
      if (defs.has(ROOT) && isRootPointer(ref)) return [ROOT, ref.slice(1)];
      return undefined;
    };
    const preferred = (name: string) =>
      name === ROOT
        ? sanitize(hint)
        : /^__schema\d+$/.test(name)
          ? sanitize(`${hint}_${name.slice(8)}`)
          : sanitize(name);

    const normalized = new Map<string, unknown>();
    const edges = new Map<string, Set<string>>();
    for (const [name, body] of defs) {
      const out = new Set<string>();
      const marked = mapRefs(body, (ref) => {
        const t = target(ref);
        if (!t) return ref;
        out.add(t[0]);
        return `\u0000def:${t[0]}${t[1]}`;
      });
      normalized.set(name, marked);
      edges.set(name, out);
    }
    const keyOf = (name: string): string => {
      const reach = new Set([name]);
      for (const n of reach) for (const m of edges.get(n)!) reach.add(m);
      const closure = [...reach].sort().map((n) => [n, normalized.get(n)]);
      return stableStringify([preferred(name), name, closure]);
    };

    const names = new Map<string, string>();
    const fresh: string[] = [];
    for (const name of defs.keys()) {
      const key = keyOf(name);
      let chosen = this.byKey.get(key);
      if (chosen === undefined) {
        chosen = this.freeName(preferred(name), io);
        this.taken.add(chosen);
        this.byKey.set(key, chosen);
        fresh.push(name);
      }
      names.set(name, chosen);
    }
    const rewrite = (value: unknown): JsonSchema =>
      mapRefs(value, (ref) => {
        const t = target(ref);
        return t ? `#/components/schemas/${names.get(t[0])}${t[1]}` : ref;
      }) as JsonSchema;
    for (const name of fresh) this.schemas[names.get(name)!] = rewrite(defs.get(name));
    const self = names.get(ROOT);
    return self ? { $ref: `#/components/schemas/${self}` } : rewrite(root);
  }

  /** Follow a `#/components/schemas/X` ref (one level) to the registered schema. */
  resolve(schema: JsonSchema): JsonSchema {
    const ref = schema.$ref;
    if (typeof ref !== 'string') return schema;
    const match = /^#\/components\/schemas\/(.+)$/.exec(ref);
    const target = match ? this.schemas[decodePointer(match[1]!)] : undefined;
    return target ?? schema;
  }
}
