import { Types, type HydratedDocument } from 'mongoose';
import { Prop, Schema, SchemaFactory } from 'bunavel/mongoose';

@Schema({ versionKey: false })
export class Cat {
  @Prop({ type: String, required: true }) name!: string;
  @Prop({ type: Number, required: true, min: 0 }) age!: number;
  @Prop({ type: Types.ObjectId, ref: 'Owner', default: null }) owner!: Types.ObjectId | null;
}

export const CatSchema = SchemaFactory.createForClass(Cat);
export type CatDocument = HydratedDocument<Cat>;
