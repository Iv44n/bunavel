import { z } from 'zod';
import { ObjectIdString } from '../../common/object-id';

export const CreateOwnerDto = z.object({ name: z.string().min(1) });

export const OwnerIdParams = z.object({ id: ObjectIdString });
