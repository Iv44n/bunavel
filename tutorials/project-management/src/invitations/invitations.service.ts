import { ForbiddenException, Injectable, NotFoundException, inject } from 'bunavel';
import { InjectDrizzle, Transactional } from 'bunavel/drizzle';
import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../database/db';
import { invitations, projects, users } from '../database/schema';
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
  @InjectDrizzle() private readonly db!: Db;
  private readonly projects = inject(ProjectsService);

  async invite(projectId: number, owner: AuthUser, email: string): Promise<void> {
    if ((await this.projects.requireMember(projectId, owner.id)) !== 'owner') {
      throw new ForbiddenException('Only the owner can invite members');
    }

    // Inviting the same address twice changes nothing.
    await this.db
      .insert(invitations)
      .values({ projectId, email, invitedBy: owner.id })
      .onConflictDoNothing({ target: [invitations.projectId, invitations.email] });
  }

  /** The invitations addressed to the user's email. */
  async forUser(user: AuthUser): Promise<Invitation[]> {
    return this.db
      .select({
        id: invitations.id,
        projectId: invitations.projectId,
        projectName: projects.name,
        invitedBy: users.name,
      })
      .from(invitations)
      .innerJoin(projects, eq(projects.id, invitations.projectId))
      .innerJoin(users, eq(users.id, invitations.invitedBy))
      .where(eq(invitations.email, user.email))
      .orderBy(asc(invitations.id));
  }

  /**
   * Joins the project: the invitation goes and the membership comes in one transaction, so a
   * failure halfway leaves the invitation in place. The delete is the claim: of two requests
   * accepting at once, only one gets the row back. Someone else's invitation reads as missing.
   */
  @Transactional()
  async accept(id: number, user: AuthUser): Promise<{ projectId: number }> {
    const [invitation] = await this.db
      .delete(invitations)
      .where(and(eq(invitations.id, id), eq(invitations.email, user.email)))
      .returning({ projectId: invitations.projectId });

    if (!invitation) throw new NotFoundException(`Invitation ${id} not found`);

    await this.projects.addMember(invitation.projectId, user.id);

    return invitation;
  }
}
