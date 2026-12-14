import { Injectable, NotFoundException, inject } from 'bunavel';
import { InjectDrizzle, Transactional } from 'bunavel/drizzle';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import type { Db } from '../database/db';
import { projects } from '../database/schema';
import type { Membership } from '../tenancy/interfaces/membership.interface';
import type { Project } from './interfaces/project.interface';

const columns = {
  id: projects.id,
  name: projects.name,
  description: projects.description,
  createdBy: projects.createdBy,
  createdAt: projects.createdAt,
  updatedAt: projects.updatedAt,
};

/** `org_id = orgId and id = id`: a project of another organization matches no row. */
const inOrg = (orgId: string, id: string) => and(eq(projects.orgId, orgId), eq(projects.id, id));

/**
 * Every query filters on `projects.orgId`, and the org id comes from the caller's membership.
 * A project id from another organization matches no row, so it answers 404 like a missing one.
 */
@Injectable()
export class ProjectsService {
  @InjectDrizzle() private readonly db!: Db;
  private readonly audit = inject(AuditService);

  async list(orgId: string): Promise<Project[]> {
    return this.db
      .select(columns)
      .from(projects)
      .where(eq(projects.orgId, orgId))
      .orderBy(asc(projects.createdAt));
  }

  async get(orgId: string, id: string): Promise<Project> {
    const [project] = await this.db.select(columns).from(projects).where(inOrg(orgId, id));

    if (!project) throw new NotFoundException('Project not found');

    return project;
  }

  @Transactional()
  async create(actor: Membership, input: { name: string; description: string }): Promise<Project> {
    const [project] = await this.db
      .insert(projects)
      .values({ ...input, orgId: actor.orgId, createdBy: actor.userId })
      .returning(columns);

    await this.record(actor, 'project.created', project!.id, { name: input.name });

    return project!;
  }

  @Transactional()
  async update(
    actor: Membership,
    id: string,
    input: { name?: string; description?: string },
  ): Promise<Project> {
    // Drizzle leaves out the fields that are undefined, so only what was sent changes.
    const [project] = await this.db
      .update(projects)
      .set({ ...input, updatedAt: sql`now()` })
      .where(inOrg(actor.orgId, id))
      .returning(columns);

    if (!project) throw new NotFoundException('Project not found');

    await this.record(actor, 'project.updated', id, input);

    return project;
  }

  @Transactional()
  async remove(actor: Membership, id: string): Promise<void> {
    const [project] = await this.db
      .delete(projects)
      .where(inOrg(actor.orgId, id))
      .returning({ name: projects.name });

    if (!project) throw new NotFoundException('Project not found');

    await this.record(actor, 'project.deleted', id, { name: project.name });
  }

  private record(
    actor: Membership,
    action: 'project.created' | 'project.updated' | 'project.deleted',
    id: string,
    data: Record<string, unknown>,
  ) {
    return this.audit.record({
      orgId: actor.orgId,
      actorId: actor.userId,
      action,
      target: `project:${id}`,
      data,
    });
  }
}
