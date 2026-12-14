import { Field, ObjectType } from 'bunavel/graphql';
import { Post } from './post.model';

@ObjectType()
export class PostEdge {
  @Field(String, { description: 'Pass it as `after` to read the posts that follow this one' })
  cursor!: string;

  @Field(() => Post) node!: Post;
}

@ObjectType()
export class PageInfo {
  @Field(Boolean) hasNextPage!: boolean;
  @Field(String, { nullable: true }) endCursor!: string | null;
}

@ObjectType({ description: 'One page of published posts, newest first' })
export class PostConnection {
  @Field(() => [PostEdge]) edges!: PostEdge[];
  @Field(() => PageInfo) pageInfo!: PageInfo;
}
