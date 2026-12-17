import type { Company, CompanyMember, MembershipStore } from "./tenant";

/** Every company a user belongs to (id and name), oldest first. */
export async function companiesOfUser(db: D1Database, userId: string): Promise<Company[]> {
  const { results } = await db
    .prepare("SELECT o.id AS id, o.name AS name FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ?1 ORDER BY m.createdAt")
    .bind(userId)
    .all<Company>();
  return results;
}

/**
 * Reads Better Auth's `member` and `user` tables in D1. This is the edge:
 * the only place that knows the table names. Every query is parameterised
 * and filtered by organizationId.
 */
export function d1MembershipStore(db: D1Database): MembershipStore {
  return {
    companiesOf: (userId) => companiesOfUser(db, userId),
    async getRole(orgId, userId) {
      const row = await db
        .prepare("SELECT role FROM member WHERE organizationId = ?1 AND userId = ?2 LIMIT 1")
        .bind(orgId, userId)
        .first<{ role: string }>();
      return row?.role ?? null;
    },
    async listMembers(orgId) {
      const { results } = await db
        .prepare(
          "SELECT m.userId AS userId, u.name AS name, u.email AS email, m.role AS role FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ?1 ORDER BY m.createdAt LIMIT 200",
        )
        .bind(orgId)
        .all<CompanyMember>();
      return results;
    },
  };
}
