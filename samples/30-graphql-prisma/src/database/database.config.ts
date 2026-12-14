/** Where the app's tables live: a Postgres URL and a schema of its own. */
export const databaseConfig = () => ({
  url: process.env.DATABASE_URL ?? 'postgres://bunavel:bunavel@localhost:5432/bunavel',
  schema: process.env.DATABASE_SCHEMA ?? 'sample_30_graphql_prisma',
});
