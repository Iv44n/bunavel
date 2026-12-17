import type {
  GraphQLNamedType,
  SelectionSetNode,
  ValidationContext,
  ValidationRule,
} from 'graphql';
import { getNamedType, GraphQLError, isInterfaceType, isObjectType } from './peers';
import { Kind } from './peers/kind';

declare module 'graphql' {
  interface GraphQLFieldExtensions<_TSource, _TContext, _TArgs> {
    /** The field's cost for `maxComplexity` (default 1). */
    complexity?: number;
  }
}

type Measure = (set: SelectionSetNode, type: GraphQLNamedType | undefined) => number;

/**
 * Walks selections (fragments inlined, cycles cut), adding what `fieldCost` gives per field.
 * Each fragment is measured once per validation (its type condition fixes its result), so a
 * document whose fragments spread each other many times costs time linear in its size, and
 * results saturate at `cap`: past the limit the exact figure doesn't matter.
 */
function walker(
  context: ValidationContext,
  combine: (fieldCost: number, inner: number) => number,
  fold: (acc: number, value: number) => number,
  fieldCost: (type: GraphQLNamedType | undefined, name: string) => number,
  cap: number,
): Measure {
  const visiting = new Set<string>();
  const memo = new Map<string, number>();
  const schema = context.getSchema();

  const measure: Measure = (set, type) => {
    let acc = 0;

    for (const sel of set.selections) {
      if (acc >= cap) return cap;

      if (sel.kind === Kind.FIELD) {
        // Introspection (__schema, __type, __typename) costs nothing: IDEs need it.
        if (sel.name.value.startsWith('__')) continue;

        const own = fieldCost(type, sel.name.value);
        const fieldType =
          type && (isObjectType(type) || isInterfaceType(type))
            ? type.getFields()[sel.name.value]?.type
            : undefined;
        const inner = sel.selectionSet
          ? measure(sel.selectionSet, fieldType ? getNamedType(fieldType) : undefined)
          : 0;

        acc = fold(acc, combine(own, inner));
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        const on = sel.typeCondition ? schema.getType(sel.typeCondition.name.value) : type;

        acc = fold(acc, measure(sel.selectionSet, on ?? undefined));
      } else {
        const name = sel.name.value;
        let value = memo.get(name);

        if (value === undefined) {
          const fragment = context.getFragment(name);

          // A cycle is reported by graphql-js's own NoFragmentCyclesRule; here it just stops.
          if (!fragment || visiting.has(name)) continue;

          visiting.add(name);
          const on = schema.getType(fragment.typeCondition.name.value) ?? undefined;

          value = measure(fragment.selectionSet, on);
          visiting.delete(name);
          memo.set(name, value);
        }

        acc = fold(acc, value);
      }
    }

    return Math.min(acc, cap);
  };

  return measure;
}

/**
 * Rejects operations nested deeper than `max` fields (`{ a { b } }` is 2). Fragments are
 * followed; introspection fields aren't counted.
 */
export function depthLimit(max: number): ValidationRule {
  if (!(Number.isInteger(max) && max > 0))
    throw new TypeError(`maxDepth must be a positive integer, got ${max}`);

  return (context) => {
    const measure = walker(
      context,
      (_own, inner) => 1 + inner,
      Math.max,
      () => 1,
      max + 1,
    );

    return {
      OperationDefinition(node) {
        const depth = measure(node.selectionSet, undefined);

        if (depth > max) {
          context.reportError(
            new GraphQLError(`Operation depth exceeds the limit of ${max}`, {
              nodes: [node],
              extensions: { code: 'QUERY_TOO_DEEP', limit: max },
            }),
          );
        }
      },
    };
  };
}

/**
 * Rejects operations whose cost exceeds `max`: each field costs its `complexity` (set with
 * `@Field(..., { complexity })` or on a resolver method), 1 by default. Fragments are
 * followed; introspection fields are free.
 */
export function complexityLimit(max: number): ValidationRule {
  if (!(Number.isInteger(max) && max > 0))
    throw new TypeError(`maxComplexity must be a positive integer, got ${max}`);

  return (context) => {
    const measure = walker(
      context,
      (own, inner) => own + inner,
      (a, b) => a + b,
      (type, name) => {
        const field =
          type && (isObjectType(type) || isInterfaceType(type))
            ? type.getFields()[name]
            : undefined;
        const cost = field?.extensions?.complexity;

        return typeof cost === 'number' ? cost : 1;
      },
      max + 1,
    );

    return {
      OperationDefinition(node) {
        const root = context.getSchema().getRootType(node.operation) ?? undefined;
        const cost = measure(node.selectionSet, root);

        if (cost > max) {
          context.reportError(
            new GraphQLError(`Operation complexity exceeds the limit of ${max}`, {
              nodes: [node],
              extensions: { code: 'QUERY_TOO_COMPLEX', limit: max },
            }),
          );
        }
      },
    };
  };
}
