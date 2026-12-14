import { afterEach, beforeEach, expect, spyOn, test, type Mock } from 'bun:test';
import { Inngest, InngestModule } from 'bunavel/inngest';
import { Test, type TestingModule, request } from 'bunavel/testing';
import { AppInngestModule, AppModule } from '../src/app.module';
import { events } from '../src/onboarding/onboarding.events';

// The HTTP side: the routes send the right events. `send()` is spied on, so nothing goes out.
let app: TestingModule;
let send: Mock<Inngest['send']>;

beforeEach(async () => {
  app = await Test.createTestingModule(AppModule).compile();
  send = spyOn(app.get(Inngest), 'send').mockResolvedValue({ ids: ['evt_1'] });
});

afterEach(() => app.close());

test('a sign-up saves the user and sends the signed-up event', async () => {
  const user = await request(app)
    .post('/users')
    .send({ email: 'ada@example.com' })
    .expect(201)
    .json();

  expect(user).toEqual({ id: 'u_1', email: 'ada@example.com', activated: false });
  expect(send).toHaveBeenCalledWith({
    name: 'sample-53/user.signed-up',
    data: { userId: 'u_1', email: 'ada@example.com' },
  });
});

test('activating sends the event the onboarding run waits for', async () => {
  await request(app).post('/users').send({ email: 'ada@example.com' }).expect(201);
  await request(app).post('/users/u_1/activate').expect(200);

  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ name: 'sample-53/user.activated', data: { userId: 'u_1' } }),
  );
  expect(await request(app).get('/users/u_1').json()).toMatchObject({ activated: true });
});

test('bad input and unknown users send nothing', async () => {
  await request(app).post('/users').send({ email: 'not-an-email' }).expect(400);
  await request(app).post('/users/u_9/activate').expect(404);
  expect(send).not.toHaveBeenCalled();
});

test('the Inngest endpoint serves both functions', async () => {
  // In cloud mode (the default) every request needs Inngest's signature; dev mode answers openly.
  const dev = await Test.createTestingModule(AppModule)
    .overrideModule(AppInngestModule)
    .useModule(InngestModule.forRoot({ id: 'sample-53-inngest', events, isDev: true }))
    .compile();

  expect(await request(dev).get('/api/inngest').expect(200).json()).toMatchObject({
    function_count: 2,
    mode: 'dev',
  });
  await dev.close();
});
