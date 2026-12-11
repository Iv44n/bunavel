import type { RequestHandler } from '../interfaces/request-handler.interface';
import { TestRequest } from './test-request';

/** A supertest-style agent over `app.handle()`: no port, no server. */
export interface RequestAgent {
  get(path: string): TestRequest;
  post(path: string): TestRequest;
  put(path: string): TestRequest;
  patch(path: string): TestRequest;
  delete(path: string): TestRequest;
  head(path: string): TestRequest;
  options(path: string): TestRequest;
}

/**
 * Send requests through the app in-process (`app.handle()`), supertest-style:
 *
 *   await request(app).get('/users/1').set('authorization', 'Bearer t').expect(200);
 *   const user = await request(app).post('/users').send({ name: 'Ada' }).expect(201).json<User>();
 *
 * The body is buffered: for streams (SSE) use `app.handle()` and read the body yourself.
 */
export function request(app: RequestHandler): RequestAgent {
  const make = (method: string) => (path: string) => new TestRequest(app, method, path);

  return {
    get: make('GET'),
    post: make('POST'),
    put: make('PUT'),
    patch: make('PATCH'),
    delete: make('DELETE'),
    head: make('HEAD'),
    options: make('OPTIONS'),
  };
}
