export type ProjectRole = 'owner' | 'member';

export interface Project {
  id: number;
  name: string;
  createdAt: Date;
}

/** A project as one of its members sees it in a list. */
export interface MemberProject extends Project {
  role: ProjectRole;
}

export interface ProjectMember {
  id: number;
  name: string;
  role: ProjectRole;
}
