import { UnauthorizedException, UseGuards, inject } from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import {
  Args,
  Context,
  Mutation,
  Query,
  Resolver,
  type GqlExecutionContext,
  type GraphQLContext,
} from 'bunavel/graphql';
import { ThrottlerGuard } from 'bunavel/throttler';
import { User } from '../users/models/user.model';
import { SessionsService } from '../users/sessions.service';
import { UsersService, toUser } from '../users/users.service';
import { bearerToken } from '../users/utils/bearer-token';
import { currentUser } from '../users/utils/current-user';
import { SignInInput, SignInSchema, type SignIn } from './dto/sign-in.input';
import { SignUpInput, SignUpSchema, type SignUp } from './dto/sign-up.input';
import { AuthPayload } from './models/auth-payload.model';

/**
 * What one signUp or signIn field costs against `maxComplexity`: a request can't hide a
 * password-guessing run in a hundred aliased `signIn` fields.
 */
const CREDENTIAL_COST = 25;

@Resolver()
export class AccountsResolver {
  private readonly users = inject(UsersService);
  private readonly sessions = inject(SessionsService);

  // ThrottlerGuard counts every call per client IP, aliased fields of one request included.
  @Mutation(() => AuthPayload, {
    description: 'Create an account and sign in',
    complexity: CREDENTIAL_COST,
  })
  @UseGuards(ThrottlerGuard)
  @Args('input', () => SignUpInput, { schema: SignUpSchema })
  async signUp(input: SignUp): Promise<AuthPayload> {
    const user = await this.users.register(input.email, input.name, input.password);

    return { token: await this.sessions.create(user.id), user: toUser(user) };
  }

  @Mutation(() => AuthPayload, {
    description: 'Exchange an email and password for a token',
    complexity: CREDENTIAL_COST,
  })
  @UseGuards(ThrottlerGuard)
  @Args('input', () => SignInInput, { schema: SignInSchema })
  async signIn(input: SignIn): Promise<AuthPayload> {
    const user = await this.users.verify(input.email, input.password);

    // One message for both cases, so the API doesn't reveal which emails have accounts.
    if (!user) throw new UnauthorizedException('Wrong email or password');

    return { token: await this.sessions.create(user.id), user: toUser(user) };
  }

  @Mutation(() => Boolean, { description: 'Revoke the token this request was sent with' })
  @UseGuards(AuthGuard)
  async signOut(ctx: GqlExecutionContext): Promise<boolean> {
    await this.sessions.revoke(bearerToken(ctx)!);

    return true;
  }

  @Query(() => User, { description: 'The signed-in user' })
  @UseGuards(AuthGuard)
  @Context()
  me(context: GraphQLContext): User {
    return toUser(currentUser(context));
  }
}
