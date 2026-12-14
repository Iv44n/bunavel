import type { CreateUserDto } from '../dto/create-user.dto';

export type User = Omit<CreateUserDto, 'password'> & { id: number };
