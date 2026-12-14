import { expect } from 'bun:test';
import type { Application } from 'bunavel';
import { request } from 'bunavel/testing';

/** The `name=value` pairs of a response's Set-Cookie headers, ready for a `cookie` header. */
export const cookieOf = (res: { headers: Headers }) =>
  res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');

/**
 * The whole visit, shared by the memory and Redis suites: an anonymous cart, login (which keeps
 * the cart and rotates the id), a flash message read once, and logout.
 */
export async function visit(app: Application): Promise<void> {
  // No cookie yet: an empty cart, and no session is created by reading.
  const empty = await request(app).get('/cart').expect(200, { items: [] });

  expect(empty.headers.getSetCookie()).toEqual([]);

  // The first change creates the session and sends its signed cookie.
  const added = await request(app)
    .post('/cart/BOOK-1')
    .expect(200, { items: ['BOOK-1'] });
  const anonymous = cookieOf(added);

  expect(added.headers.get('set-cookie')).toMatch(/^sid=[^;]+; .*HttpOnly; SameSite=Lax/);
  await request(app).post('/cart/PEN-2').set('cookie', anonymous).expect(200);
  await request(app).get('/account').set('cookie', anonymous).expect(401);

  // Login gives the session a new id and keeps the cart.
  const login = await request(app)
    .post('/auth/login')
    .set('cookie', anonymous)
    .send({ email: 'ada@example.com', password: 'correct horse battery' })
    .expect(200);
  const signedIn = cookieOf(login);

  expect(signedIn).not.toBe(anonymous);
  await request(app)
    .get('/cart')
    .set('cookie', signedIn)
    .expect(200, { items: ['BOOK-1', 'PEN-2'] });
  // The id from before login is worthless now.
  await request(app).get('/cart').set('cookie', anonymous).expect(200, { items: [] });

  // The flash message is there once.
  const account = { user: { id: 'u1', email: 'ada@example.com', name: 'Ada' } };

  await request(app)
    .get('/account')
    .set('cookie', signedIn)
    .expect(200, { ...account, messages: ['Welcome back, Ada'] });
  await request(app)
    .get('/account')
    .set('cookie', signedIn)
    .expect(200, { ...account, messages: [] });

  // Logout destroys the session and clears the cookie.
  const logout = await request(app).post('/auth/logout').set('cookie', signedIn).expect(200);

  expect(logout.headers.get('set-cookie')).toMatch(/^sid=; /);
  await request(app).get('/account').set('cookie', signedIn).expect(401);
}
