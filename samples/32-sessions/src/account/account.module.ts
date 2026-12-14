import { Module } from 'bunavel';
import { AccountController } from './account.controller';

@Module({ controllers: [AccountController] })
export class AccountModule {}
