import { Module } from 'bunavel';
import { PagesController } from './pages.controller';

@Module({ controllers: [PagesController] })
export class PagesModule {}
