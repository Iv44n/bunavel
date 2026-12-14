import { Injectable } from 'bunavel';
import { InjectDrizzle, Transactional } from 'bunavel/drizzle';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { Db } from '../database/db';
import { projectMembers, projects, users } from '../database/schema';
import type {
  MemberProject,
  Project,
  ProjectMember,
  ProjectRole,
} from './interfaces/project.interface';

const projectColumns = { id: projects.id, name: projects.name, createdAt: projects.createdAt };

/**
 * Every method runs on the injected database: inside a `@Transactional()` method (here or in
 * a caller) it is that transaction.
 */
@Injectable()
export class ProjectsRepository {
  @InjectDrizzle() private readonly db!: Db;

  /** Creates the project and makes its creator the owner, in one transaction. */
  @Transactional()
  async create(name: string, ownerId: number): Promise<MemberProject> {
    const [project] = await this.db.insert(projects).values({ name }).returning(projectColumns);

    await this.db
      .insert(projectMembers)
      .values({ projectId: project!.id, userId: ownerId, role: 'owner' });

    return { ...project!, role: 'owner' };
  }

  async listForUser(userId: number): Promise<MemberProject[]> {
    return this.db
      .select({ ...projectColumns, role: projectMembers.role })
      .from(projects)
      .innerJoin(projectMembers, eq(projectMembers.projectId, projects.id))
      .where(eq(projectMembers.userId, userId))
      .orderBy(asc(projects.id));
  }

  async findById(id: number): Promise<Project | undefined> {
    const [project] = await this.db
      .select(projectColumns)
      .from(projects)
      .where(eq(projects.id, id));

    return project;
  }

  async role(projectId: number, userId: number): Promise<ProjectRole | undefined> {
    const [row] = await this.db
      .select({ role: projectMembers.role })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)));

    return row?.role;
  }

  async members(projectId: number): Promise<ProjectMember[]> {
    return this.db
      .select({ id: users.id, name: users.name, role: projectMembers.role })
      .from(projectMembers)
      .innerJoin(users, eq(users.id, projectMembers.userId))
      .where(eq(projectMembers.projectId, projectId))
      .orderBy(desc(projectMembers.role), asc(users.id));
  }

  /** Adds a member; someone who already belongs keeps their role. */
  async addMember(projectId: number, userId: number): Promise<void> {
    await this.db
      .insert(projectMembers)
      .values({ projectId, userId, role: 'member' })
      .onConflictDoNothing();
  }
}
