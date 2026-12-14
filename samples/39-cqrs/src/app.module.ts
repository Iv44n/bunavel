import { Module } from 'bunavel';
import { CqrsModule } from 'bunavel/cqrs';
import { CatsModule } from './cats/cats.module';
import { CqrsErrors } from './errors/cqrs-errors.service';
import { WelcomeModule } from './welcome/welcome.module';

// CqrsModule is global: every module can inject the CommandBus, QueryBus and EventBus.
@Module({
  imports: [CqrsModule.forRoot(), CatsModule, WelcomeModule],
  providers: [CqrsErrors],
})
export class AppModule {}
