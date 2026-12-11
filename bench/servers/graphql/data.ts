// The data every GraphQL server resolves, so each does the same work.
export const PORT = Number(process.env.PORT ?? 4000);
export const USERS = new Map([['1', { id: '1', name: 'Ada' }]]);
export const postsOf = (userId: string) =>
  [1, 2, 3].map((n) => ({ id: `${userId}-${n}`, title: `Post ${n}` }));

/** The schema, for the schema-first servers (GraphQL Yoga). */
export const TYPE_DEFS = /* GraphQL */ `
  type Post {
    id: ID!
    title: String!
  }
  type User {
    id: ID!
    name: String!
    posts: [Post!]!
  }
  type Query {
    hello: String!
    user(id: ID!): User
  }
`;

/** Resolvers for the schema-first servers: `posts` is its own field resolver. */
export const RESOLVERS = {
  Query: {
    hello: () => 'world',
    user: (_: unknown, { id }: { id: string }) => USERS.get(id) ?? null,
  },
  User: { posts: (user: { id: string }) => postsOf(user.id) },
};
