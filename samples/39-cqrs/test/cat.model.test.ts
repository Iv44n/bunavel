import { describe, expect, test } from 'bun:test';
import { ConflictException } from 'bunavel';
import { CatAdopted } from '../src/cats/events/cat-adopted.event';
import { CatRenamed } from '../src/cats/events/cat-renamed.event';
import { Cat } from '../src/cats/models/cat.model';

describe('Cat aggregate (unit)', () => {
  test('apply() records the event and changes the state through on<EventName>()', () => {
    const cat = new Cat(1, 'Tom');

    cat.adopt('Ann');
    cat.rename('Thomas');

    expect(cat.owner).toBe('Ann');
    expect(cat.name).toBe('Thomas');
    expect(cat.getUncommittedEvents()).toEqual([
      new CatAdopted(1, 'Ann'),
      new CatRenamed(1, 'Thomas'),
    ]);
    // The recorded events are private: JSON shows only the state.
    expect(JSON.parse(JSON.stringify(cat))).toEqual({ id: 1, name: 'Thomas', owner: 'Ann' });
  });

  test('a second adoption is refused before anything is recorded', () => {
    const cat = new Cat(1, 'Tom');

    cat.adopt('Ann');
    cat.uncommit();

    expect(() => cat.adopt('Bo')).toThrow(ConflictException);
    expect(cat.getUncommittedEvents()).toEqual([]);
  });

  test('loadFromHistory() rebuilds the state without recording anything', () => {
    const cat = new Cat(5, 'Kit');

    cat.loadFromHistory([new CatAdopted(5, 'Zed'), new CatRenamed(5, 'Kitty')]);

    expect(cat.owner).toBe('Zed');
    expect(cat.name).toBe('Kitty');
    expect(cat.getUncommittedEvents()).toEqual([]);
  });
});
