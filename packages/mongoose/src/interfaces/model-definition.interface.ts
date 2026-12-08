import type { Schema } from 'mongoose';

/** A discriminator of a model: `Model.discriminator(name, schema, value)`. */
export interface DiscriminatorOptions {
  name: string;
  schema: Schema;
  /** The value stored in the discriminator key. Default: `name`. */
  value?: string;
}

/** A model for `MongooseModule.forFeature()`. */
export interface ModelDefinition {
  /** The model's name: the injection key and Mongoose's model name (`Cat.name`). */
  name: string;
  schema: Schema;
  /** The collection. Default: Mongoose's pluralized name, or the schema's `collection`. */
  collection?: string;
  discriminators?: DiscriminatorOptions[];
}
