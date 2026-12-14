import { Module } from 'bunavel';
import { ProjectEvents } from './project-events.service';

/** Global, so every feature module can publish without importing it. */
@Module({ global: true, providers: [ProjectEvents], exports: [ProjectEvents] })
export class EventsModule {}
