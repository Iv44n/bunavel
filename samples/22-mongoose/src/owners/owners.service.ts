import { Injectable, NotFoundException } from 'bunavel';
import { InjectModel } from 'bunavel/mongoose';
import type { Model } from 'mongoose';
import { Owner, type OwnerDocument } from './owner.schema';

@Injectable()
export class OwnersService {
  @InjectModel(Owner.name) private readonly owners!: Model<Owner>;

  create(name: string): Promise<OwnerDocument> {
    return this.owners.create({ name });
  }

  async findOne(id: string): Promise<OwnerDocument> {
    const owner = await this.owners.findById(id).exec();

    if (!owner) throw new NotFoundException(`Owner ${id} not found`);

    return owner;
  }

  /** Inside a transaction this query uses its session by itself: no `{ session }` to pass. */
  async addCat(id: string): Promise<void> {
    const result = await this.owners.updateOne({ _id: id }, { $inc: { catCount: 1 } }).exec();

    if (result.matchedCount === 0) throw new NotFoundException(`Owner ${id} not found`);
  }
}
