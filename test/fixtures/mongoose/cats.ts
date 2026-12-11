import { Types, type HydratedDocument, type Model } from 'mongoose';
import {
  InjectConnection,
  InjectModel,
  InjectTransactionHost,
  MongooseTransactionHost,
  Prop,
  Schema,
  SchemaFactory,
  Transactional,
} from 'bunavel/mongoose';
import type { Connection } from 'mongoose';

/** Fields a base class declares, inherited by a schema. */
export abstract class Named {
  @Prop({ type: String, required: true, trim: true }) name!: string;
}

@Schema({ timestamps: true })
export class Owner extends Named {
  @Prop({ type: Number, default: 0 }) cats!: number;
}
export const OwnerSchema = SchemaFactory.createForClass(Owner);

@Schema({ collection: 'bunavel_cats' })
export class Cat extends Named {
  @Prop({ type: Number, min: 0 }) age?: number;
  @Prop([String]) tags!: string[];
  @Prop({ type: Types.ObjectId, ref: 'Owner' }) owner?: Types.ObjectId;

  /** A method, through `schema.loadClass()`. */
  greet(this: Cat) {
    return `meow, I am ${this.name}`;
  }

  /** A virtual, through `schema.loadClass()`. */
  get label(): string {
    return `${this.name} (${this.age ?? '?'})`;
  }
}
export const CatSchema = SchemaFactory.createForClass(Cat);
export type CatDocument = HydratedDocument<Cat>;

export const models = [
  { name: Cat.name, schema: CatSchema },
  { name: Owner.name, schema: OwnerSchema },
];

export class Shelter {
  @InjectModel(Cat.name) readonly cats!: Model<Cat>;
  @InjectModel(Owner.name) readonly owners!: Model<Owner>;
  @InjectConnection() readonly connection!: Connection;
  @InjectTransactionHost() readonly host!: MongooseTransactionHost;

  /** No `{ session }` anywhere: Mongoose's AsyncLocalStorage carries the host's. */
  @Transactional()
  async adopt(catName: string, ownerName: string, fail = false) {
    const [owner] = await this.owners.create([{ name: ownerName }]);

    await this.cats.create([{ name: catName, owner: owner!._id }]);
    await this.owners.updateOne({ _id: owner!._id }, { $inc: { cats: 1 } });

    if (fail) throw new Error('adoption refused');

    return owner!;
  }

  @Transactional({ propagation: 'requiresNew' })
  async log(name: string) {
    await this.owners.create([{ name: `log ${name}` }]);
  }

  @Transactional()
  async adoptWithLog(name: string) {
    await this.owners.create([{ name }]);
    await this.log(name);
    throw new Error('rolled back');
  }

  async ownerNames() {
    return (await this.owners.find().sort({ name: 1 })).map((o) => o.name);
  }
}
