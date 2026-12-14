import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type {
  MemberProject,
  Project,
  ProjectMember,
  ProjectRole,
} from './interfaces/project.interface';

@Injectable()
export class ProjectsRepository {
  private readonly sql = inject(Sql);

  /** Creates the project and makes its creator the owner, in one transaction. */
  create(name: string, ownerId: number): Promise<MemberProject> {
    return this.sql.begin(async (tx) => {
      const [project] = await tx<Project[]>`
        insert into projects (name) values (${name}) returning id, name, created_at as "createdAt"`;

      await tx`
        insert into project_members (project_id, user_id, role)
        values (${project!.id}, ${ownerId}, 'owner')`;

      return { ...project!, role: 'owner' as const };
    });
  }

  listForUser(userId: number): Promise<MemberProject[]> {
    return this.sql<MemberProject[]>`
      select p.id, p.name, p.created_at as "createdAt", m.role
      from projects p join project_members m on m.project_id = p.id
      where m.user_id = ${userId}
      order by p.id`;
  }

  async findById(id: number): Promise<Project | undefined> {
    const [project] = await this.sql<Project[]>`
      select id, name, created_at as "createdAt" from projects where id = ${id}`;

    return project;
  }

  async role(projectId: number, userId: number): Promise<ProjectRole | undefined> {
    const [row] = await this.sql<Array<{ role: ProjectRole }>>`
      select role from project_members where project_id = ${projectId} and user_id = ${userId}`;

    return row?.role;
  }

  members(projectId: number): Promise<ProjectMember[]> {
    return this.sql<ProjectMember[]>`
      select u.id, u.name, m.role
      from project_members m join users u on u.id = m.user_id
      where m.project_id = ${projectId}
      order by m.role desc, u.id`;
  }

  /** `db` is the pool by default; pass a sql.begin() handle to run in its transaction. */
  async addMember(projectId: number, userId: number, db: Sql = this.sql): Promise<void> {
    await db`
      insert into project_members (project_id, user_id, role) values (${projectId}, ${userId}, 'member')
      on conflict do nothing`;
  }
}
