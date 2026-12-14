import { Module, type DynamicModule } from 'bunavel';
import { Instance } from './instance';

@Module({})
export class InstanceModule {
  static forRoot(id: string): DynamicModule {
    return {
      module: InstanceModule,
      global: true,
      providers: [{ provide: Instance, useValue: new Instance(id) }],
      exports: [Instance],
    };
  }
}
