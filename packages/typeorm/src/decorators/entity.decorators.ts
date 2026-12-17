import { typeorm } from '../utils/peers';
import type { RelationDecorator, RelationIdDecorator, UniqueDecorator } from './adapted.types';
import { adapt, applyMembers } from './legacy.decorator';

/*
 * TypeORM's entity decorators, adapted for standard decorators (see `legacy()`). Same names
 * and arguments as TypeORM's; import them from `bunavel/typeorm` instead of `typeorm`.
 * Standard decorators emit no `design:type`, so give every column its type:
 * `@Column('text')`, `@Column({ type: 'int' })`.
 */

export const Entity = adapt(typeorm.Entity);
export const ViewEntity = adapt(typeorm.ViewEntity);
export const ChildEntity = adapt(typeorm.ChildEntity);
export const TableInheritance = adapt(typeorm.TableInheritance);
const adaptedColumn = adapt(typeorm.Column);

/**
 * TypeORM's `@Column()`. For an embedded (`@Column(() => Address)`), the embedded class has
 * no class decorator to apply its `@Column()`s, so they are applied when TypeORM first calls
 * the type function.
 */
export const Column: typeof adaptedColumn = (...args: Parameters<typeof adaptedColumn>) => {
  const [first, ...rest] = args;

  if (typeof first !== 'function') return adaptedColumn(...args);

  const type = first as (...a: unknown[]) => unknown;

  const embedded = (...a: unknown[]) => {
    const cls = type(...a);

    applyMembers(cls);

    return cls;
  };

  return (adaptedColumn as (...a: unknown[]) => ReturnType<typeof adaptedColumn>)(
    embedded,
    ...rest,
  );
};

export const PrimaryColumn = adapt(typeorm.PrimaryColumn);
export const PrimaryGeneratedColumn = adapt(typeorm.PrimaryGeneratedColumn);
export const CreateDateColumn = adapt(typeorm.CreateDateColumn);
export const UpdateDateColumn = adapt(typeorm.UpdateDateColumn);
export const DeleteDateColumn = adapt(typeorm.DeleteDateColumn);
export const VersionColumn = adapt(typeorm.VersionColumn);
export const ViewColumn = adapt(typeorm.ViewColumn);
export const Generated = adapt(typeorm.Generated);
export const Index = adapt(typeorm.Index);
export const Unique: UniqueDecorator = adapt(typeorm.Unique) as UniqueDecorator;
export const Check = adapt(typeorm.Check);
export const OneToOne: RelationDecorator = adapt(typeorm.OneToOne) as RelationDecorator;
export const OneToMany: RelationDecorator = adapt(typeorm.OneToMany) as RelationDecorator;
export const ManyToOne: RelationDecorator = adapt(typeorm.ManyToOne) as RelationDecorator;
export const ManyToMany: RelationDecorator = adapt(typeorm.ManyToMany) as RelationDecorator;
export const JoinColumn = adapt(typeorm.JoinColumn);
export const JoinTable = adapt(typeorm.JoinTable);
export const RelationId: RelationIdDecorator = adapt(typeorm.RelationId) as RelationIdDecorator;
export const BeforeInsert = adapt(typeorm.BeforeInsert);
export const AfterInsert = adapt(typeorm.AfterInsert);
export const BeforeUpdate = adapt(typeorm.BeforeUpdate);
export const AfterUpdate = adapt(typeorm.AfterUpdate);
export const BeforeRemove = adapt(typeorm.BeforeRemove);
export const AfterRemove = adapt(typeorm.AfterRemove);
export const AfterLoad = adapt(typeorm.AfterLoad);
export const Tree = adapt(typeorm.Tree);
export const TreeChildren = adapt(typeorm.TreeChildren);
export const TreeParent = adapt(typeorm.TreeParent);
export const TreeLevelColumn = adapt(typeorm.TreeLevelColumn);
