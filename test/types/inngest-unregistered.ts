// Typechecked by tsconfig.types.json, without a Register['inngestEvents'] augmentation:
// send() takes any event, as in the SDK, and eventType() triggers still type event.data.
import { Inngest, InngestFunction, eventType, type InngestContext } from 'bunavel/inngest';

const ping = eventType('test/ping', { schema: undefined });

export async function untyped(inngest: Inngest) {
  await inngest.send({ name: 'anything/goes', data: { whatever: 1 } });
  await inngest.send([{ name: 'a' }, { name: 'b', data: {} }]);
}

export class Untyped {
  @InngestFunction({ id: 'u', triggers: { event: 'free/form' } })
  u({ event }: InngestContext<{ event: 'free/form' }>) {
    const name: 'free/form' | 'inngest/function.invoked' = event.name;

    return [name, event.data.anything];
  }

  @InngestFunction({ id: 'v', triggers: [ping] })
  v({ event }: InngestContext<[typeof ping]>) {
    return event.data;
  }
}
