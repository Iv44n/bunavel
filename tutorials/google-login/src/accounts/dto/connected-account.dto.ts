import { z } from 'zod';

export const ConnectedAccount = z
  .object({
    provider: z.string().describe('`credential` for email and password, or `google`'),
    accountId: z.string().describe("The provider's id for the account"),
    connectedAt: z.iso.datetime(),
  })
  .meta({ id: 'ConnectedAccount' });

export const ConnectedAccounts = z.array(ConnectedAccount).meta({ id: 'ConnectedAccounts' });

export const ProviderParams = z.object({ provider: z.enum(['credential', 'google']) });
