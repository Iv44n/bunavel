import { Prop, Schema, SchemaFactory } from 'bunavel/mongoose';
import type { HydratedDocument } from 'mongoose';

@Schema({
  timestamps: true,
  versionKey: false,
  // Responses show `id` (a string) instead of Mongo's `_id`.
  toJSON: {
    transform: (_doc, ret: Record<string, unknown>) => {
      const { _id, ...rest } = ret;

      return { id: String(_id), ...rest };
    },
  },
})
export class Product {
  @Prop({ type: String, required: true, trim: true }) name!: string;
  @Prop({ type: String, required: true, unique: true, uppercase: true, trim: true }) sku!: string;
  @Prop({ type: String, default: '' }) description!: string;
  /** In cents, so prices add up exactly. */
  @Prop({ type: Number, required: true, min: 0 }) price!: number;
  @Prop({ type: String, required: true, lowercase: true, trim: true, index: true })
  category!: string;
  @Prop({ type: [String], default: [] }) tags!: string[];
  @Prop({ type: Number, default: 0, min: 0 }) stock!: number;
  createdAt!: Date;
  updatedAt!: Date;
}

export const ProductSchema = SchemaFactory.createForClass(Product);

// Listing a category sorted by price is the common query.
ProductSchema.index({ category: 1, price: 1 });

export type ProductDocument = HydratedDocument<Product>;
