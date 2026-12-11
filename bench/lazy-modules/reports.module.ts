// The heavy part of the sample app: a reports feature that pulls in big libraries (an ORM, a
// GraphQL schema) and many providers. Only some commands need it.
import { Module, inject } from 'bunavel';
import { GraphQLObjectType, GraphQLSchema, GraphQLString } from 'graphql';
import mongoose from 'mongoose';
import { DataSource } from 'typeorm';

export class ReportSchema {
  readonly schema = new GraphQLSchema({
    query: new GraphQLObjectType({
      name: 'Query',
      fields: { report: { type: GraphQLString, resolve: () => 'ok' } },
    }),
  });
  readonly model = new mongoose.Schema({ name: String, total: Number });
  readonly orm = DataSource;
}

// A feature module's worth of services.
const services = Array.from({ length: 150 }, (_, i) => {
  const cls = class {
    readonly schema = inject(ReportSchema);
  };

  Object.defineProperty(cls, 'name', { value: `ReportPart${i}` });

  return cls;
});

export class ReportsService {
  private readonly schema = inject(ReportSchema);
  build(): string {
    return `report with ${Object.keys(this.schema.schema.getTypeMap()).length} types`;
  }
}

@Module({ providers: [ReportSchema, ReportsService, ...services], exports: [ReportsService] })
export class ReportsModule {}
