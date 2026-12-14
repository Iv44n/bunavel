import { Controller, Get, Post, UseGuards, inject, type Ctx } from 'bunavel';
import { Public } from 'bunavel/auth';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from 'bunavel/openapi';
import { SkipThrottle, ThrottlerGuard } from 'bunavel/throttler';
import { RefreshDto, SignInDto, SignUpDto } from './dto/credentials.dto';
import { GoogleIdTokenDto } from './dto/google.dto';
import { Me, TokenPair } from './dto/tokens.dto';
import { TokensService } from './tokens.service';

/**
 * Rate-limited per client IP and route: routes that check credentials by the `credentials` limit
 * (against password guessing), refresh and sign-out by the looser `tokens` limit.
 */
@Controller('/auth')
@UseGuards(ThrottlerGuard)
@ApiTags('Auth')
@ApiTooManyRequestsResponse({ description: 'Too many attempts: wait for Retry-After seconds' })
export class IdentityController {
  private readonly tokens = inject(TokensService);

  @Post('/sign-up', { body: SignUpDto })
  @Public()
  @SkipThrottle({ tokens: true })
  @ApiCreatedResponse({ type: TokenPair })
  async signUp(ctx: Ctx<'/sign-up', { body: typeof SignUpDto }>) {
    const tokens = await this.tokens.signUp(ctx.body);

    ctx.status(201);

    return tokens;
  }

  @Post('/sign-in', { body: SignInDto })
  @Public()
  @SkipThrottle({ tokens: true })
  @ApiOkResponse({ type: TokenPair })
  @ApiUnauthorizedResponse({ description: 'Wrong email or password' })
  signIn(ctx: Ctx<'/sign-in', { body: typeof SignInDto }>) {
    return this.tokens.signIn(ctx.body);
  }

  @Post('/google', { body: GoogleIdTokenDto })
  @Public()
  @SkipThrottle({ tokens: true })
  @ApiOkResponse({ type: TokenPair })
  @ApiUnauthorizedResponse({ description: 'Invalid ID token' })
  @ApiConflictResponse({ description: 'The email has an account: connect Google to it instead' })
  signInWithGoogle(ctx: Ctx<'/google', { body: typeof GoogleIdTokenDto }>) {
    return this.tokens.signInWithGoogle(ctx.body.idToken, ctx.body.nonce);
  }

  @Post('/refresh', { body: RefreshDto })
  @Public()
  @SkipThrottle({ credentials: true })
  @ApiOkResponse({ type: TokenPair })
  @ApiUnauthorizedResponse({ description: 'Unknown, expired or already used refresh token' })
  refresh(ctx: Ctx<'/refresh', { body: typeof RefreshDto }>) {
    return this.tokens.refresh(ctx.body.refreshToken);
  }

  @Post('/sign-out', { body: RefreshDto })
  @Public()
  @SkipThrottle({ credentials: true })
  @ApiNoContentResponse({ description: 'The refresh token no longer works' })
  async signOut(ctx: Ctx<'/sign-out', { body: typeof RefreshDto }>) {
    await this.tokens.revoke(ctx.body.refreshToken);
  }

  @Get('/me')
  @SkipThrottle()
  @ApiOkResponse({ type: Me })
  me(ctx: Ctx<'/me'>) {
    const { id, email, name } = ctx.user!;

    return { id, email, name };
  }

  @Get('/jwks')
  @Public()
  @SkipThrottle()
  @ApiOkResponse({ description: 'The public keys that verify access tokens' })
  jwks() {
    return this.tokens.jwks();
  }
}
