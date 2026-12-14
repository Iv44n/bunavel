import { ForbiddenException, Injectable, NotFoundException, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import { ProjectsService } from '../projects/projects.service';
import type { AuthUser } from '../users/interfaces/auth-user.interface';

export interface Invitation {
  id: number;
  projectId: number;
  projectName: string;
  invitedBy: string;
}

/**
 * Members join by accepting an invitation sent to their email. Inviting answers the same
 * whether or not the email has an account, so the endpoint can't be used to find out who
 * signed up.
 */
@Injectable()
export class InvitationsService {
  private readonly sql = inject(Sql);
  private readonly projects = inject(ProjectsService);

  async invite(projectId: number, owner: AuthUser, email: string): Promise<void> {
    if ((await this.projects.requireMember(projectId, owner.id)) !== 'owner') {
      throw new ForbiddenException('Only the owner can invite members');
    }

    await this.sql`
      insert into invitations (project_id, email, invited_by)
      values (${projectId}, ${email}, ${owner.id})
      on conflict (project_id, email) do nothing`;
  }

  /** The invitations addressed to the user's email. */
  forUser(user: AuthUser): Promise<Invitation[]> {
    return this.sql<Invitation[]>`
      select i.id, i.project_id as "projectId", p.name as "projectName", u.name as "invitedBy"
      from invitations i
        join projects p on p.id = i.project_id
        join users u on u.id = i.invited_by
      where i.email = ${user.email}
      order by i.id`;
  }

  /**
   * Joins the project: the invitation goes and the membership comes in one transaction, so a
   * failure halfway leaves the invitation in place. Someone else's invitation reads as missing.
   */
  accept(id: number, user: AuthUser): Promise<{ projectId: number }> {
    return this.sql.begin(async (tx) => {
      const [invitation] = await tx<Array<{ projectId: number }>>`
        delete from invitations where id = ${id} and email = ${user.email}
        returning project_id as "projectId"`;

      if (!invitation) throw new NotFoundException(`Invitation ${id} not found`);

      await this.projects.addMember(invitation.projectId, user.id, tx);

      return invitation;
    });
  }
}
