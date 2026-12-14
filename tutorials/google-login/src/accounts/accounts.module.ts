import { Module } from 'bunavel';
import { TokensModule } from '../identity/tokens.module';
import { AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';

@Module({
  imports: [TokensModule],
  controllers: [AccountsController],
  providers: [AccountsService],
})
export class AccountsModule {}
