import type { CreateCatDto } from '../dto/create-cat.dto';

export type Cat = CreateCatDto & { id: number };
