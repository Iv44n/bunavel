import { Module } from 'bunavel';
import { AuthModule as BunavelAuthModule } from 'bunavel/auth';
import { sessionAuthenticator } from 'bunavel/session';
import { UsersModule } from '../users/users.module';
import { UsersService } from '../users/users.service';
import { AuthController } from './auth.controller';

@Module({
  imports: [
    UsersModule,
    // ctx.user is the user whose id login() stored in the session.
    BunavelAuthModule.forRootAsync({
      imports: [UsersModule],
      inject: [UsersService],
      useFactory: (users: UsersService) => ({
        authenticate: sessionAuthenticator({ load: (id: string) => users.find(id) }),
      }),
    }),
  ],
  controllers: [AuthController],
})
export class AuthModule {}
