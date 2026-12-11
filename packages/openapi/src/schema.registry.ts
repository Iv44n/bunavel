import { LOCAL_DEF, ROOT } from './openapi.constants';
import type { JsonSchema, SchemaIO } from './openapi.types';
import { anyRef } from './utils/any-ref.util';
import { decodePointer } from './utils/decode-pointer.util';
import { isRecord } from './utils/is-record.util';
import { isRootPointer } from './utils/is-root-pointer.util';
import { mapRefs } from './utils/map-refs.util';
import { sanitize } from './utils/sanitize.util';
import { stableStringify } from './utils/stable-stringify.util';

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
