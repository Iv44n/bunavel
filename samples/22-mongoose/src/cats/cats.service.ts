import { Injectable, NotFoundException, inject } from 'bunavel';
import { InjectModel, Transactional } from 'bunavel/mongoose';
import type { Model } from 'mongoose';
import { OwnersService } from '../owners/owners.service';
import { Cat, type CatDocument } from './cat.schema';
import type { CreateCat, UpdateCat } from './dto/cat.dto';

@Injectable()
export class CatsService {
  @InjectModel(Cat.name) private readonly cats!: Model<Cat>;
  private readonly owners = inject(OwnersService);

  // exec() turns Mongoose's queries (thenables) into promises.
  findAll(): Promise<CatDocument[]> {
    return this.cats.find().sort({ _id: 1 }).exec();
  }

  async findOne(id: string): Promise<CatDocument> {
    const cat = await this.cats.findById(id).exec();

    if (!cat) throw new NotFoundException(`Cat ${id} not found`);

    return cat;
  }

  create(input: CreateCat): Promise<CatDocument> {
    return this.cats.create(input);
  }

  async update(id: string, input: UpdateCat): Promise<CatDocument> {
    const cat = await this.cats
      .findByIdAndUpdate(id, input, { returnDocument: 'after', runValidators: true })
      .exec();

    if (!cat) throw new NotFoundException(`Cat ${id} not found`);

    return cat;
  }

  async remove(id: string): Promise<void> {
    const result = await this.cats.deleteOne({ _id: id }).exec();

    if (result.deletedCount === 0) throw new NotFoundException(`Cat ${id} not found`);
  }

  /**
   * Bumps the owner's cat count and gives them the cat in one MongoDB transaction. Every query of
   * the connection's models joins it, so an unknown cat rolls back the owner's new count too.
   */
  @Transactional()
  async adopt(id: string, ownerId: string): Promise<CatDocument> {
    await this.owners.addCat(ownerId);
    const cat = await this.cats
      .findByIdAndUpdate(id, { owner: ownerId }, { returnDocument: 'after' })
      .exec();

    if (!cat) throw new NotFoundException(`Cat ${id} not found`);

    return cat;
  }
}
