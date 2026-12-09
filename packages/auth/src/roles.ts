import type { Kysely } from 'kysely'
import type { Database } from '@analytics/db'
import type { Role } from './types'

const RANK: Record<Role, number> = { viewer: 1, admin: 2, owner: 3 }

/** viewer (1) < admin (2) < owner (3). */
export function roleRank(role: Role): number {
  return RANK[role]
}

/**
 * The caller's role on the project, or null (not a member, or the project does not exist or
 * is soft-deleted: same answer, so ids cannot be probed). No cache: removing a member takes
 * effect on the next request.
 */
export async function resolveRole(
  db: Kysely<Database>,
  userId: string,
  projectId: string,
): Promise<Role | null> {
  const row = await db
    .selectFrom('members')
    .innerJoin('projects', 'projects.id', 'members.project_id')
    .select('members.role')
    .where('members.project_id', '=', projectId)
    .where('members.user_id', '=', userId)
    .where('projects.deleted_at', 'is', null)
    .executeTakeFirst()
  return row?.role ?? null
}

export const PROJECT_ID_RE = /^prj_[0-9A-Za-z]{10,40}$/

/** `/api/projects/:projectId/...` */
export function projectFromParam(params: Record<string, string>): string | null {
  return params.projectId ?? null
}

/** `/api/query?project=prj_...`, `/api/live?project=prj_...` */
export function projectFromQuery(request: Request): string | null {
  return new URL(request.url).searchParams.get('project')
}

/** `/api/archive/project_id=prj_.../...` */
export function projectFromArchivePath(pathname: string): string | null {
  const m = /^\/api\/archive\/project_id=([^/]*)/.exec(pathname)
  return m ? m[1] : null
}
