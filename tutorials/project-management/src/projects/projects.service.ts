import { Injectable, NotFoundException, inject } from 'bunavel';
import type { Sql } from 'bunavel/sql';
import type { AuthUser } from '../users/interfaces/auth-user.interface';
import type { ProjectRole } from './interfaces/project.interface';
import { ProjectsRepository } from './projects.repository';

@Injectable()
export class ProjectsService {
  private readonly projects = inject(ProjectsRepository);

  create(owner: AuthUser, name: string) {
    return this.projects.create(name, owner.id);
  }

  listFor(user: AuthUser) {
    return this.projects.listForUser(user.id);
  }

  async get(projectId: number, user: AuthUser) {
    const role = await this.requireMember(projectId, user.id);
    const project = await this.projects.findById(projectId);

    return { ...project!, role, members: await this.projects.members(projectId) };
  }

  /**
   * The user's role in the project. Anyone else gets a 404, the same as for a project that
   * doesn't exist, so ids can't be probed.
   */
  async requireMember(projectId: number, userId: number): Promise<ProjectRole> {
    const role = await this.projects.role(projectId, userId);

    if (!role) throw new NotFoundException(`Project ${projectId} not found`);

    return role;
  }

  /** Whether the user belongs to the project: assignees must. */
  async isMember(projectId: number, userId: number): Promise<boolean> {
    return (await this.projects.role(projectId, userId)) !== undefined;
  }

  addMember(projectId: number, userId: number, tx?: Sql): Promise<void> {
    return this.projects.addMember(projectId, userId, tx);
  }
}
