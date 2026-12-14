import { Module } from 'bunavel';
import { SignupController } from './signup.controller';
import { SignupService } from './signup.service';

@Module({
  controllers: [SignupController],
  providers: [SignupService],
})
export class SignupModule {}
