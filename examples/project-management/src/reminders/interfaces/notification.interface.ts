export interface Notification {
  id: number;
  taskId: number;
  message: string;
  createdAt: Date;
  readAt: Date | null;
}

/** A task the reminder job claimed: due soon, open, assigned, not reminded yet. */
export interface DueTask {
  id: number;
  projectId: number;
  title: string;
  dueAt: Date;
  assigneeId: number;
}
