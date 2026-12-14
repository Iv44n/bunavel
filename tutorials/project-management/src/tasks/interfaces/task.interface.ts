export type TaskStatus = 'todo' | 'doing' | 'done';

export interface Task {
  id: number;
  projectId: number;
  title: string;
  description: string;
  status: TaskStatus;
  assigneeId: number | null;
  dueAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
