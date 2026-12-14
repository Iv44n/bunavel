import { ConflictException, Injectable } from 'bunavel';
import type { CreateUserDto } from './dto/create-user.dto';
import type { ListUsersQuery } from './dto/user-query.dto';
import type { User } from './interfaces/user.interface';
import type { z } from 'zod';

@Injectable()
export class UsersService {
  private readonly users = new Map<number, User>();
  private nextId = 1;

  create({ password: _password, ...input }: CreateUserDto): User {
    if ([...this.users.values()].some((user) => user.email === input.email)) {
      throw new ConflictException(`${input.email} is already registered`);
    }

    const user = { id: this.nextId++, ...input };

    this.users.set(user.id, user);

    return user;
  }

  list({ page, perPage, role, sort }: z.output<typeof ListUsersQuery>): User[] {
    const direction = sort.startsWith('-') ? -1 : 1;

    return [...this.users.values()]
      .filter((user) => !role || user.role === role)
      .sort((a, b) => a.name.localeCompare(b.name) * direction)
      .slice((page - 1) * perPage, page * perPage);
  }

  findOne(id: number): User | undefined {
    return this.users.get(id);
  }
}
