import { z } from 'zod';
import { Name } from '../../accounts/dto/account.dto';

export const CreateOrgBody = z.object({ name: Name });

export const OrgParams = z.object({ orgId: z.uuid() });
export const MemberParams = OrgParams.extend({ userId: z.uuid() });

// The owner role isn't handed out: each organization has exactly one owner, its creator.
export const ChangeRoleBody = z.object({ role: z.enum(['admin', 'member']) });
