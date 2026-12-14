import type { User } from 'bunavel';
import { Policy } from 'bunavel/auth';
import type { Cat } from './interfaces/cat.interface';

/** The rules about cats: the abilities `cat.update` and `cat.remove`. */
@Policy('cat')
export class CatPolicy {
  // Runs before every cat ability: admins may do anything, others fall through.
  before(user: User) {
    if (user.role === 'admin') return true;

    return undefined;
  }

  update(user: User, cat: Cat) {
    return cat.ownerId === user.id;
  }

  remove(user: User, cat: Cat) {
    return cat.ownerId === user.id;
  }
}
