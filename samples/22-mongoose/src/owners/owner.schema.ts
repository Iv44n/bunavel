import type { HydratedDocument } from 'mongoose';
import { Prop, Schema, SchemaFactory } from 'bunavel/mongoose';

@Schema({ versionKey: false })
export class Owner {
  @Prop({ type: String, required: true }) name!: string;
  @Prop({ type: Number, default: 0 }) catCount!: number;
}

export const OwnerSchema = SchemaFactory.createForClass(Owner);
export type OwnerDocument = HydratedDocument<Owner>;
