import { Injectable, NotFoundException, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import { AuditService } from '../audit/audit.service';
import type { Membership } from '../tenancy/interfaces/membership.interface';
import type { Project } from './interfaces/project.interface';

/**
 * Every query has `org_id = ${orgId}` in it, and the org id comes from the caller's membership.
 * A project id from another organization matches no row, so it answers 404 like a missing one.
 */
@Injectable()
export class ProjectsService {
  private readonly sql = inject(Sql);
  private readonly audit = inject(AuditService);
  private readonly columns = this.sql`
    id, name, description, created_by as "createdBy",
    created_at as "createdAt", updated_at as "updatedAt"`;

  list(orgId: string): Promise<Project[]> {
    return this.sql<Project[]>`
      select ${this.columns} from projects where org_id = ${orgId} order by created_at`;
  }

  async get(orgId: string, id: string): Promise<Project> {
    const [project] = await this.sql<Project[]>`
      select ${this.columns} from projects where org_id = ${orgId} and id = ${id}`;

    if (!project) throw new NotFoundException('Project not found');

    return project;
  }

  create(actor: Membership, input: { name: string; description: string }): Promise<Project> {
    return this.sql.begin(async (tx) => {
      const [project] = await tx<Project[]>`
        insert into projects (org_id, name, description, created_by)
        values (${actor.orgId}, ${input.name}, ${input.description}, ${actor.userId})
        returning ${this.columns}`;

      await this.record(tx, actor, 'project.created', project!.id, { name: input.name });

      return project!;
    });
  }

  update(
    actor: Membership,
    id: string,
    input: { name?: string; description?: string },
  ): Promise<Project> {
    return this.sql.begin(async (tx) => {
      const [project] = await tx<Project[]>`
        update projects set
          name = coalesce(${input.name ?? null}, name),
          description = coalesce(${input.description ?? null}, description),
          updated_at = now()
        where org_id = ${actor.orgId} and id = ${id}
        returning ${this.columns}`;

      if (!project) throw new NotFoundException('Project not found');

      await this.record(tx, actor, 'project.updated', id, input);

      return project;
    });
  }

  remove(actor: Membership, id: string): Promise<void> {
    return this.sql.begin(async (tx) => {
      const [project] = await tx<{ name: string }[]>`
        delete from projects where org_id = ${actor.orgId} and id = ${id} returning name`;

      if (!project) throw new NotFoundException('Project not found');

      await this.record(tx, actor, 'project.deleted', id, { name: project.name });
    });
  }

  private record(
    tx: Parameters<AuditService['record']>[0],
    actor: Membership,
    action: 'project.created' | 'project.updated' | 'project.deleted',
    id: string,
    data: Record<string, unknown>,
  ) {
    return this.audit.record(tx, {
      orgId: actor.orgId,
      actorId: actor.userId,
      action,
      target: `project:${id}`,
      data,
    });
  }
}
