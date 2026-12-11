import type { Scenario } from './harness';

/** The original scenarios: routing, validation, guards, policies, filters, middleware, static files, limits, scopes. */
const auth = { authorization: 'Bearer t1' };

export const coreScenarios: Scenario[] = [
  { name: 'GET /health (text)', method: 'GET', path: '/health', expect: 200 },
  { name: 'GET /users/:id (json)', method: 'GET', path: '/users/42', expect: 200 },
  {
    name: 'POST /users (zod)',
    method: 'POST',
    path: '/users',
    body: JSON.stringify({ name: 'Ada', email: 'ada@example.com', age: 36 }),
    expect: 201,
  },
  // Feature scenarios: what a real app runs per request.
  { name: 'GET /me (guard+intercept)', method: 'GET', path: '/me', headers: auth, expect: 200 },
  {
    name: 'GET /projects/:id (policy)',
    method: 'GET',
    path: '/projects/7',
    headers: auth,
    expect: 200,
  },
  {
    name: 'POST /orders (full stack)',
    method: 'POST',
    path: '/orders?dryRun=false',
    headers: auth,
    body: JSON.stringify({ sku: 'sku-1', qty: 2 }),
    expect: 201,
  },
  { name: 'GET /boom (filter → 422)', method: 'GET', path: '/boom', expect: 422 },
  // Newer feature scenarios, each in its own server process (see `group`).
  {
    name: 'GET /mw (2 middleware)',
    method: 'GET',
    path: '/mw',
    expect: 200,
    group: 'middleware',
    expectHeaders: { 'x-global': '1', 'x-scoped': '1' },
  },
  {
    name: 'GET static 1 KB',
    method: 'GET',
    path: '/static/1k.txt',
    expect: 200,
    group: 'static',
  },
  {
    name: 'GET static 100 KB',
    method: 'GET',
    path: '/static/100k.txt',
    expect: 200,
    group: 'static',
  },
  {
    name: 'GET /limited (req-id+throttle)',
    method: 'GET',
    path: '/limited',
    expect: 200,
    group: 'limit',
    present: ['x-request-id'],
    counting: true,
  },
  {
    name: 'GET /scoped (Scope.REQUEST)',
    method: 'GET',
    path: '/scoped',
    headers: { 'x-tenant': 'acme' },
    expect: 200,
    group: 'scoped',
    only: ['bunavel', 'nest'],
    skipNote: 'no DI container with request scopes',
  },
];
