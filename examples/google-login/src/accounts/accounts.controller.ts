import { Controller, Delete, Get, Post, UseGuards, inject, type Ctx } from 'bunavel';
import {
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from 'bunavel/openapi';
import { SkipThrottle, ThrottlerGuard } from 'bunavel/throttler';
import { GoogleIdTokenDto } from '../identity/dto/google.dto';
import { AccountsService } from './accounts.service';
import { ConnectedAccounts, ProviderParams } from './dto/connected-account.dto';

/** The signed-in user's connected accounts. Needs an access token, like every route. */
@Controller('/me/accounts')
@UseGuards(ThrottlerGuard)
@ApiTags('Accounts')
@ApiForbiddenResponse({ description: 'Changes need a sign-in from the last few minutes' })
export class AccountsController {
  private readonly accounts = inject(AccountsService);

  @Get('/')
  @SkipThrottle()
  @ApiOkResponse({ type: ConnectedAccounts })
  list(ctx: Ctx<'/'>) {
    return this.accounts.list(ctx.user!.id);
  }

  @Post('/google', { body: GoogleIdTokenDto })
  @ApiOkResponse({ type: ConnectedAccounts })
  @ApiUnauthorizedResponse({ description: 'Invalid ID token' })
  @ApiConflictResponse({ description: 'Another Google account is connected, or this one is taken' })
  connectGoogle(ctx: Ctx<'/google', { body: typeof GoogleIdTokenDto }>) {
    return this.accounts.connectGoogle(ctx.user!, ctx.body.idToken, ctx.body.nonce);
  }

  @Delete('/:provider', { params: ProviderParams })
  @ApiOkResponse({ type: ConnectedAccounts })
  @ApiConflictResponse({ description: 'It is the only way left to sign in' })
  disconnect(ctx: Ctx<'/:provider', { params: typeof ProviderParams }>) {
    return this.accounts.disconnect(ctx.user!, ctx.params.provider);
  }
}
