// auth 모듈의 DB 접근. 순수 SQL만 쓴다 (규칙 6).
import type { Pool } from 'pg';
import type { components } from '@academy/contracts/auth';

export type Membership = components['schemas']['Membership'];

export function createAuthRepository(db: Pool) {
  /** 마지막으로 쓴 뒤 기한이 지난 로그인 기록을 모두 지운다. */
  const deleteExpiredSessions = async (idleDays: number): Promise<void> => {
    await db.query('DELETE FROM sessions WHERE last_used_at <= now() - make_interval(days => $1)', [idleDays]);
  };

  return {
    /** 제공자의 회원 번호로 가입한 계정을 찾는다. 없으면 null 이고, 여기서 만들지 않는다. */
    async findAccountByIdentity(provider: string, subject: string): Promise<string | null> {
      const { rows } = await db.query<{ account_id: string }>(
        'SELECT account_id FROM account_identities WHERE provider = $1 AND subject = $2',
        [provider, subject],
      );
      return rows[0]?.account_id ?? null;
    },

    deleteExpiredSessions,

    /** 로그인 기록을 만든다. 기한이 지난 기록은 이때도 같이 지운다. */
    async createSession(accountId: string, tokenHash: string, idleDays: number): Promise<void> {
      await deleteExpiredSessions(idleDays);
      await db.query('INSERT INTO sessions (token_hash, account_id) VALUES ($1, $2)', [tokenHash, accountId]);
    },

    /** 기한 안의 기록이면 마지막으로 쓴 시각을 지금으로 하고 계정을 준다. 기한이 지났으면 지우고 null. */
    async touchSession(tokenHash: string, idleDays: number): Promise<string | null> {
      const { rows } = await db.query<{ account_id: string }>(
        `UPDATE sessions SET last_used_at = now()
         WHERE token_hash = $1 AND last_used_at > now() - make_interval(days => $2)
         RETURNING account_id`,
        [tokenHash, idleDays],
      );
      if (rows[0]) return rows[0].account_id;
      await db.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
      return null;
    },

    async deleteSession(tokenHash: string): Promise<void> {
      await db.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
    },

    /** 원장·강사로 속한 학원과 역할 */
    async listMemberships(accountId: string): Promise<Membership[]> {
      const { rows } = await db.query<{ academy_id: string; role: Membership['role'] }>(
        'SELECT academy_id, role FROM teachers WHERE account_id = $1 ORDER BY created_at, id',
        [accountId],
      );
      return rows.map((r) => ({ academyId: r.academy_id, role: r.role }));
    },
  };
}

export type AuthRepository = ReturnType<typeof createAuthRepository>;
