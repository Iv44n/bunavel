import { Column, Entity, OneToMany, PrimaryGeneratedColumn } from 'bunavel/typeorm';
import { Cat } from '../cats/cat.entity';

@Entity('owners')
export class Owner {
  @PrimaryGeneratedColumn() id!: number;
  @Column('varchar') name!: string;
  @Column('int', { default: 0 }) catCount!: number;
  @OneToMany(() => Cat, (cat) => cat.owner) cats!: Cat[];
}
