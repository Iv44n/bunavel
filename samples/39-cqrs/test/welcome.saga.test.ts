import { describe, expect, spyOn, test } from 'bun:test';
import { EventBus, type ICommandHandler } from 'bunavel/cqrs';
import { Test, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { CatAdopted } from '../src/cats/events/cat-adopted.event';
import { CqrsErrors } from '../src/errors/cqrs-errors.service';
import { SendWelcomePack } from '../src/welcome/commands/send-welcome-pack.command';
import { SendWelcomePackHandler } from '../src/welcome/commands/send-welcome-pack.handler';

describe('WelcomeSagas', () => {
  test('an overridden handler still receives the commands the saga sends', async () => {
    const sent: SendWelcomePack[] = [];
    const fake: ICommandHandler<SendWelcomePack> = {
      execute: async (command) => {
        sent.push(command);
      },
    };

    await using app = await Test.createTestingModule(AppModule)
      .overrideProvider(SendWelcomePackHandler)
      .useValue(fake as SendWelcomePackHandler) // the real class has private fields
      .compile();
    await app.init();

    // Publishing the event directly is enough: the saga doesn't care who published it.
    await app.get(EventBus).publish(new CatAdopted(42, 'Ann'));
    await app.get(EventBus).idle();

    expect(sent).toEqual([new SendWelcomePack(42, 'Ann')]);
    await request(app).get('/welcome-packs').expect(200, []);
  });

  test('a failing saga command is reported to the UnhandledExceptionBus, not to the adopter', async () => {
    const fake: ICommandHandler<SendWelcomePack> = {
      execute: async () => {
        throw new Error('courier down');
      },
    };

    await using app = await Test.createTestingModule(AppModule)
      .overrideProvider(SendWelcomePackHandler)
      .useValue(fake as SendWelcomePackHandler)
      .compile();
    await app.init();
    const errors = app.get(CqrsErrors);
    // CqrsErrors logs the failure; keep the test output clean.
    const log = spyOn(console, 'error').mockImplementation(() => {});
    let catId: number;

    try {
      const cat = await request(app).post('/cats').send({ name: 'Tom' }).json<{ id: number }>();

      catId = cat.id;
      // The adoption succeeds: the welcome pack is background work.
      await request(app).post(`/cats/${cat.id}/adopt`).send({ owner: 'Ann' }).expect(200);
      await app.get(EventBus).idle();
      expect(log).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
    }

    expect(errors.reported).toHaveLength(1);
    expect(errors.reported[0]).toMatchObject({
      source: 'saga-command',
      cause: new SendWelcomePack(catId, 'Ann'),
      exception: new Error('courier down'),
    });
  });
});
