import { Column, Entity, ManyToOne, PrimaryGeneratedColumn } from 'bunavel/typeorm';
import { Owner } from '../owners/owner.entity';

@Entity('cats')
export class Cat {
  @PrimaryGeneratedColumn() id!: number;
  @Column('varchar') name!: string;
  @Column('int') age!: number;
  @ManyToOne(() => Owner, (owner) => owner.cats, { nullable: true, eager: true })
  owner!: Owner | null;
}
