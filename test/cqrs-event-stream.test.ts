import { describe, expect, test } from 'bun:test';
import { EventStream, type IEvent } from 'bunavel/cqrs';

class OrderPlaced {
  constructor(readonly id: number) {}
}
class OrderPaid {
  constructor(readonly id: number) {}
}

describe('EventStream', () => {
  const take = async <T>(stream: AsyncIterable<T>) => {
    const out: T[] = [];

    for await (const v of stream) out.push(v);

    return out;
  };

  test('ofType, filter, map, flatMap and tap chain lazily and in order', async () => {
    const tapped: unknown[] = [];
    const source = EventStream.from<IEvent>([
      new OrderPlaced(1),
      new OrderPaid(2),
      new OrderPlaced(3),
      new OrderPaid(4),
    ]);
    const out = await take(
      source
        .ofType(OrderPaid)
        .tap((e) => void tapped.push(e.id))
        .filter(async (e) => e.id > 2)
        .map(async (e) => e.id * 10)
        .flatMap((n) => [n, n + 1]),
    );

    expect(out).toEqual([40, 41]);
    expect(tapped).toEqual([2, 4]);
  });

  test('ofType takes several classes and matches subclasses', async () => {
    class Late extends OrderPaid {}
    const out = await take(
      EventStream.from<IEvent>([new OrderPlaced(1), new Late(2), {}]).ofType(
        OrderPlaced,
        OrderPaid,
      ),
    );

    expect(out.map((e) => e.id)).toEqual([1, 2]);
    expect(() => EventStream.from([]).ofType()).toThrow('at least one class');
    expect(() => EventStream.from([]).ofType('x' as never)).toThrow('takes classes');
  });

  test('flatMap accepts async iterables; from() accepts async iterables', async () => {
    async function* gen() {
      yield 1;
      yield 2;
    }

    const out = await take(
      EventStream.from(gen()).flatMap(async (n) => (n === 1 ? gen() : [n * 10])),
    );

    expect(out).toEqual([1, 2, 20]);
    expect(await take(EventStream.from(gen()))).toEqual([1, 2]);
  });
});
