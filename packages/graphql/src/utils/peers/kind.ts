import type * as GraphQL from 'graphql';
import { GraphQLKind } from './index';

/*
 * graphql's Kind as graphql exports it: a value, the union of AST kinds, and a namespace with
 * each kind's type (`Kind.FIELD` as a type). Kinds that not every supported graphql has
 * (FRAGMENT_ARGUMENT, in 17 only; the coordinate kinds and DIRECTIVE_EXTENSION, not in 16.8)
 * are `never` where missing.
 */
type Kinds = typeof GraphQL.Kind;

export const Kind: Kinds = GraphQLKind;
export type Kind = GraphQL.Kind;
export declare namespace Kind {
  type ARGUMENT = Kinds['ARGUMENT'];
  type ARGUMENT_COORDINATE = Kinds extends { ARGUMENT_COORDINATE: infer K } ? K : never;
  type BOOLEAN = Kinds['BOOLEAN'];
  type DIRECTIVE = Kinds['DIRECTIVE'];
  type DIRECTIVE_ARGUMENT_COORDINATE = Kinds extends { DIRECTIVE_ARGUMENT_COORDINATE: infer K }
    ? K
    : never;
  type DIRECTIVE_COORDINATE = Kinds extends { DIRECTIVE_COORDINATE: infer K } ? K : never;
  type DIRECTIVE_DEFINITION = Kinds['DIRECTIVE_DEFINITION'];
  type DIRECTIVE_EXTENSION = Kinds extends { DIRECTIVE_EXTENSION: infer K } ? K : never;
  type DOCUMENT = Kinds['DOCUMENT'];
  type ENUM = Kinds['ENUM'];
  type ENUM_TYPE_DEFINITION = Kinds['ENUM_TYPE_DEFINITION'];
  type ENUM_TYPE_EXTENSION = Kinds['ENUM_TYPE_EXTENSION'];
  type ENUM_VALUE_DEFINITION = Kinds['ENUM_VALUE_DEFINITION'];
  type FIELD = Kinds['FIELD'];
  type FIELD_DEFINITION = Kinds['FIELD_DEFINITION'];
  type FLOAT = Kinds['FLOAT'];
  type FRAGMENT_ARGUMENT = Kinds extends { FRAGMENT_ARGUMENT: infer K } ? K : never;
  type FRAGMENT_DEFINITION = Kinds['FRAGMENT_DEFINITION'];
  type FRAGMENT_SPREAD = Kinds['FRAGMENT_SPREAD'];
  type INLINE_FRAGMENT = Kinds['INLINE_FRAGMENT'];
  type INPUT_OBJECT_TYPE_DEFINITION = Kinds['INPUT_OBJECT_TYPE_DEFINITION'];
  type INPUT_OBJECT_TYPE_EXTENSION = Kinds['INPUT_OBJECT_TYPE_EXTENSION'];
  type INPUT_VALUE_DEFINITION = Kinds['INPUT_VALUE_DEFINITION'];
  type INT = Kinds['INT'];
  type INTERFACE_TYPE_DEFINITION = Kinds['INTERFACE_TYPE_DEFINITION'];
  type INTERFACE_TYPE_EXTENSION = Kinds['INTERFACE_TYPE_EXTENSION'];
  type LIST = Kinds['LIST'];
  type LIST_TYPE = Kinds['LIST_TYPE'];
  type MEMBER_COORDINATE = Kinds extends { MEMBER_COORDINATE: infer K } ? K : never;
  type NAME = Kinds['NAME'];
  type NAMED_TYPE = Kinds['NAMED_TYPE'];
  type NON_NULL_TYPE = Kinds['NON_NULL_TYPE'];
  type NULL = Kinds['NULL'];
  type OBJECT = Kinds['OBJECT'];
  type OBJECT_FIELD = Kinds['OBJECT_FIELD'];
  type OBJECT_TYPE_DEFINITION = Kinds['OBJECT_TYPE_DEFINITION'];
  type OBJECT_TYPE_EXTENSION = Kinds['OBJECT_TYPE_EXTENSION'];
  type OPERATION_DEFINITION = Kinds['OPERATION_DEFINITION'];
  type OPERATION_TYPE_DEFINITION = Kinds['OPERATION_TYPE_DEFINITION'];
  type SCALAR_TYPE_DEFINITION = Kinds['SCALAR_TYPE_DEFINITION'];
  type SCALAR_TYPE_EXTENSION = Kinds['SCALAR_TYPE_EXTENSION'];
  type SCHEMA_DEFINITION = Kinds['SCHEMA_DEFINITION'];
  type SCHEMA_EXTENSION = Kinds['SCHEMA_EXTENSION'];
  type SELECTION_SET = Kinds['SELECTION_SET'];
  type STRING = Kinds['STRING'];
  type TYPE_COORDINATE = Kinds extends { TYPE_COORDINATE: infer K } ? K : never;
  type UNION_TYPE_DEFINITION = Kinds['UNION_TYPE_DEFINITION'];
  type UNION_TYPE_EXTENSION = Kinds['UNION_TYPE_EXTENSION'];
  type VARIABLE = Kinds['VARIABLE'];
  type VARIABLE_DEFINITION = Kinds['VARIABLE_DEFINITION'];
}
