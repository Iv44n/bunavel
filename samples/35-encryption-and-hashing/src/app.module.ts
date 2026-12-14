import { Module } from 'bunavel';
import { EncryptionModule, PasswordsModule } from 'bunavel/auth';
import { encryptionOptions } from './crypto.config';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    // Both global: Passwords and Encryption can be injected anywhere.
    PasswordsModule.forRoot({ algorithm: 'argon2id' }),
    EncryptionModule.forRootAsync({ useFactory: () => encryptionOptions() }),
    UsersModule,
  ],
})
export class AppModule {}
