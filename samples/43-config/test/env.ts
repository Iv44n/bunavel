/** A complete, valid environment for the tests, so they never depend on process.env. */
export const validEnv = {
  NODE_ENV: 'test',
  APP_NAME: 'Cats API',
  API_KEY: 'test-key-123',
  FEATURES: 'adoption, search',
  DATABASE_URL: 'postgres://cats:s3cret@db.internal:5432/cats',
  DB_POOL_MAX: '5',
  MAIL_FROM: 'Cats API <noreply@example.com>',
  MAIL_SANDBOX: 'false',
};
