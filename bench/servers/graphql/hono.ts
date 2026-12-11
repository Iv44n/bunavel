// Hono with GraphQL Yoga, mounted through yoga.fetch as Yoga's Hono integration guide shows.
import { createSchema, createYoga } from 'graphql-yoga';
import { Hono } from 'hono';
import { PORT, RESOLVERS, TYPE_DEFS } from './data';

const yoga = createYoga({
  schema: createSchema({ typeDefs: TYPE_DEFS, resolvers: RESOLVERS }),
  graphiql: false,
  landingPage: false,
  logging: false,
});

const app = new Hono();

app.get('/health', (c) => c.text('ok'));
app.on(['GET', 'POST'], '/graphql', (c) => yoga.fetch(c.req.raw));

Bun.serve({ port: PORT, fetch: app.fetch });
