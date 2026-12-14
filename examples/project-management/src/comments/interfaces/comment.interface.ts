export interface Comment {
  id: number;
  taskId: number;
  author: { id: number; name: string };
  body: string;
  createdAt: Date;
}
