import { Command } from 'bunavel/cqrs';

export class SendWelcomePack extends Command<void> {
  constructor(
    readonly catId: number,
    readonly owner: string,
  ) {
    super();
  }
}
