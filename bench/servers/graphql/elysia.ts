// Elysia with GraphQL Yoga 6, its fetch handler on an Elysia route (as Hono mounts it). The
// official @elysiajs/graphql-yoga plugin pins its own Yoga 3, so it isn't used.
import { Elysia } from 'elysia';
import { createSchema, createYoga } from 'graphql-yoga';
import { PORT, RESOLVERS, TYPE_DEFS } from './data';

const yoga = createYoga({
  schema: createSchema({ typeDefs: TYPE_DEFS, resolvers: RESOLVERS }),
  graphiql: false,
  landingPage: false,
  logging: false,
});

new Elysia()
  .get('/health', () => 'ok')
  // Only `request` is read, so Elysia leaves the body for Yoga to parse.
  .get('/graphql', ({ request }) => yoga.fetch(request))
  .post('/graphql', ({ request }) => yoga.fetch(request))
  .listen(PORT);
