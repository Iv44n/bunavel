export interface Reminder {
  id: number;
  message: string;
  dueAt: string;
  firedAt: string | null;
}
