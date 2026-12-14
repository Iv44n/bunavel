export type ProjectEventType =
  'task.created' | 'task.updated' | 'task.deleted' | 'comment.added' | 'task.reminder';

/** Something that happened in a project, as its live stream sends it. */
export interface ProjectEvent {
  /** Increases by one per event in this process: the SSE `id`. */
  id: number;
  type: ProjectEventType;
  projectId: number;
  data: unknown;
}
