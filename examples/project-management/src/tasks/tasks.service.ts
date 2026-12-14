import { Injectable, NotFoundException, UnprocessableEntityException, inject } from 'bunavel';
import { ProjectEvents } from '../events/project-events.service';
import { ProjectsService } from '../projects/projects.service';
import type { AuthUser } from '../users/interfaces/auth-user.interface';
import type { CreateTask, ListTasks, UpdateTask } from './dto/task.dto';
import type { Task } from './interfaces/task.interface';
import { TasksRepository } from './tasks.repository';

@Injectable()
export class TasksService {
  private readonly tasks = inject(TasksRepository);
  private readonly projects = inject(ProjectsService);
  private readonly events = inject(ProjectEvents);

  async create(projectId: number, user: AuthUser, input: CreateTask): Promise<Task> {
    await this.projects.requireMember(projectId, user.id);
    await this.checkAssignee(projectId, input.assigneeId);

    const task = await this.tasks.create(projectId, input);

    this.events.publish(projectId, 'task.created', task);

    return task;
  }

  async list(projectId: number, user: AuthUser, filter: ListTasks): Promise<Task[]> {
    await this.projects.requireMember(projectId, user.id);

    return this.tasks.list(projectId, filter);
  }

  /** The task, if the user is a member of its project; a 404 otherwise. */
  async get(id: number, user: AuthUser): Promise<Task> {
    const task = await this.tasks.findById(id);

    if (!task || !(await this.projects.isMember(task.projectId, user.id))) {
      throw new NotFoundException(`Task ${id} not found`);
    }

    return task;
  }

  async update(id: number, user: AuthUser, patch: UpdateTask): Promise<Task> {
    const task = await this.get(id, user);

    if (patch.assigneeId !== undefined) await this.checkAssignee(task.projectId, patch.assigneeId);

    const updated = (await this.tasks.update(id, patch))!;

    this.events.publish(task.projectId, 'task.updated', updated);

    return updated;
  }

  async remove(id: number, user: AuthUser): Promise<void> {
    const task = await this.get(id, user);

    await this.tasks.remove(id);
    this.events.publish(task.projectId, 'task.deleted', { id });
  }

  private async checkAssignee(projectId: number, assigneeId: number | null): Promise<void> {
    if (assigneeId !== null && !(await this.projects.isMember(projectId, assigneeId))) {
      throw new UnprocessableEntityException('The assignee must be a member of the project');
    }
  }
}
