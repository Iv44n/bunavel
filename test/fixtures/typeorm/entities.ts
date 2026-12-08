import { EntitySchema } from 'typeorm';
import {
  BeforeInsert,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'bunavel/typeorm';

/** Columns a base class declares, inherited by an entity. */
export abstract class Stamped {
  @CreateDateColumn() createdAt!: Date;
  @Column({ type: 'varchar', nullable: true }) source!: string | null;
}

@Entity('to_users')
export class User extends Stamped {
  @PrimaryGeneratedColumn() id!: number;
  @Column('varchar') name!: string;
  @Column({ type: 'int', default: 0 }) balance!: number;
  @OneToMany(() => Post, (post) => post.author) posts!: Post[];

  @BeforeInsert()
  setSource() {
    this.source ??= 'hook';
  }
}

@Entity('to_posts')
export class Post {
  @PrimaryGeneratedColumn() id!: number;
  @Column('varchar') title!: string;
  @Column('int') authorId!: number;
  @ManyToOne(() => User, (user) => user.posts, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'authorId' })
  author!: User;
}

/** A decorator-free entity, as TypeORM's `EntitySchema`. */
export interface Tag {
  id: number;
  label: string;
}

export const TagSchema = new EntitySchema<Tag>({
  name: 'Tag',
  tableName: 'to_tags',
  columns: {
    id: { type: 'int', primary: true, generated: true },
    label: { type: 'varchar' },
  },
});
