// 로그인, 로그인 기록, 내 계정. 가짜 로그인 제공자와 가짜 데이터만 쓴다 (규칙 1).
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../apps/api/src/app.ts';
import type { AuthOptions } from '../../apps/api/src/auth.ts';
import { createFakeIdentityProvider } from '../../integrations/identity/src/index.ts';
import { loadContractChecker } from '../helpers/contract-checker.ts';
import { testDatabaseUrl } from '../helpers/test-db.ts';

const WEB_ORIGIN = 'http://academy.localhost:5173';
const SESSION_COOKIE = 'academy_session';
const SECURE_SESSION_COOKIE = '__Host-academy_session';
const STATE_COOKIE = 'academy_login_state';
const THIRTY_DAYS = 30 * 24 * 60 * 60;

const { errors: contractErrors } = loadContractChecker('auth.yaml');

type Response = Awaited<ReturnType<FastifyInstance['inject']>>;

let db: pg.Pool;
let app: FastifyInstance;

function testAuth(overrides: Partial<AuthOptions> = {}): AuthOptions {
  return {
    providers: [createFakeIdentityProvider()],
    cookieSecret: 'test-only-secret-test-only-secret',
    allowedOrigins: [WEB_ORIGIN],
    publicApiPath: '',
    ...overrides,
  };
}

beforeAll(async () => {
  db = new pg.Pool({ connectionString: testDatabaseUrl() });
  app = buildApp({ db, auth: testAuth() });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await db.end();
});

beforeEach(async () => {
  await db.query(
    'TRUNCATE sessions, account_identities, class_enrollments, classes, students, teachers, academies, accounts',
  );
});

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const cookieOf = (res: Response, name: string) => res.cookies.find((c) => c.name === name);

async function count(table: 'accounts' | 'account_identities' | 'sessions' | 'academies'): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
  return rows[0]!.n;
}

/** 가짜 원장(또는 강사): 계정, 가짜 제공자의 회원 번호, 학원, 역할 */
async function seedStaff(subject: string, role: 'director' | 'teacher' = 'director') {
  const account = await db.query<{ id: string }>('INSERT INTO accounts DEFAULT VALUES RETURNING id');
  const accountId = account.rows[0]!.id;
  await db.query(`INSERT INTO account_identities (provider, subject, account_id) VALUES ('fake', $1, $2)`, [
    subject,
    accountId,
  ]);
  const academy = await db.query<{ id: string }>(`INSERT INTO academies (name) VALUES ('가짜학원') RETURNING id`);
  const academyId = academy.rows[0]!.id;
  await db.query(`INSERT INTO teachers (academy_id, name, account_id, role) VALUES ($1, '가짜구성원', $2, $3)`, [
    academyId,
    accountId,
    role,
  ]);
  return { accountId, academyId };
}

interface LoginOptions {
  returnTo?: string;
  /** 이미 갖고 있는 쿠키 (같은 브라우저에서 다시 로그인할 때) */
  cookies?: Record<string, string>;
  target?: FastifyInstance;
  sessionCookie?: string;
}

/** 가짜 제공자로 로그인을 처음부터 끝까지 한다. */
async function login(subject: string, options: LoginOptions = {}) {
  const target = options.target ?? app;
  const params = new URLSearchParams({ loginHint: subject });
  if (options.returnTo) params.set('returnTo', options.returnTo);
  const start = await target.inject({ method: 'GET', url: `/auth/fake/start?${params}` });
  expect(start.statusCode).toBe(302);
  const state = cookieOf(start, STATE_COOKIE);
  expect(state, 'state 쿠키').toBeDefined();
  // 실제 제공자라면 여기서 제공자의 화면을 거친다. 가짜 제공자는 바로 돌아올 주소를 준다.
  const back = new URL(start.headers.location as string, WEB_ORIGIN);
  const finish = await target.inject({
    method: 'GET',
    url: back.pathname + back.search,
    cookies: { ...options.cookies, [STATE_COOKIE]: state!.value },
  });
  return { start, finish, session: cookieOf(finish, options.sessionCookie ?? SESSION_COOKIE) };
}

const me = (cookies: Record<string, string> = {}, target = app) =>
  target.inject({ method: 'GET', url: '/me', cookies });

describe('로그인 제공자', () => {
  it('켜져 있는 제공자만 알려 준다', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/providers' });
    expect(res.statusCode).toBe(200);
    expect(contractErrors('AuthProviderList', res.json())).toBeNull();
    expect(res.json()).toEqual({ items: [{ id: 'fake' }] });
  });

  it('켜져 있지 않은 제공자로는 로그인할 수 없다', async () => {
    for (const url of ['/auth/kakao/start', '/auth/kakao/callback?code=x&state=y']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(404);
      expect(contractErrors('Error', res.json())).toBeNull();
    }
  });

  it('제공자 이름의 모양이 틀리면 400', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/Not-A-Provider/start' });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('VALIDATION_ERROR');
  });
});

describe('로그인 시작', () => {
  it('state 쿠키를 주고 제공자의 로그인 주소로 보낸다', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/fake/start' });
    expect(res.statusCode).toBe(302);
    const location = new URL(res.headers.location as string);
    expect(location.origin + location.pathname).toBe(`${WEB_ORIGIN}/auth/fake/callback`);
    expect(location.searchParams.get('state')).toBeTruthy();
    const state = cookieOf(res, STATE_COOKIE)!;
    expect(state).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/auth' });
    expect(state.maxAge).toBeGreaterThan(0);
    expect(state.maxAge).toBeLessThanOrEqual(600);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('돌아갈 경로는 같은 주소 안의 경로만 받는다', async () => {
    for (const bad of ['//evil.example', 'https://evil.example', '/\\evil.example', 'app', '/a b', '/app/반', '/a\nb']) {
      const res = await app.inject({ method: 'GET', url: `/auth/fake/start?returnTo=${encodeURIComponent(bad)}` });
      expect(res.statusCode, bad).toBe(400);
      expect(contractErrors('Error', res.json())).toBeNull();
      expect(cookieOf(res, STATE_COOKIE)).toBeUndefined();
    }
  });
});

describe('로그인 끝내기', () => {
  it('가입한 계정이면 로그인 기록을 만들고 쿠키를 준 뒤 로그인 뒤 화면으로 보낸다', async () => {
    const { accountId } = await seedStaff('fake-director');
    const { finish, session } = await login('fake-director');
    expect(finish.statusCode).toBe(302);
    expect(finish.headers.location).toBe('/app');
    expect(finish.headers['cache-control']).toBe('no-store');
    expect(session).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/', maxAge: THIRTY_DAYS });
    expect(session!.secure).toBeFalsy();
    expect(session!.domain).toBeUndefined();
    // state 쿠키는 한 번 쓰고 지운다
    expect(cookieOf(finish, STATE_COOKIE)!.value).toBe('');
    // 서버에는 쿠키 값이 아니라 그 해시만 남는다
    const { rows } = await db.query('SELECT token_hash, account_id FROM sessions');
    expect(rows).toEqual([{ token_hash: sha256(session!.value), account_id: accountId }]);
  });

  it('돌아갈 경로를 받았으면 그곳으로 보낸다', async () => {
    await seedStaff('fake-director');
    const { finish } = await login('fake-director', { returnTo: '/app/classes?tab=1' });
    expect(finish.headers.location).toBe('/app/classes?tab=1');
    // 한글이 든 경로는 %로 인코딩한 모양 그대로 돌려준다
    const encoded = await login('fake-director', { returnTo: '/app/%EB%B0%98' });
    expect(encoded.finish.headers.location).toBe('/app/%EB%B0%98');
  });

  it('가입하지 않은 계정은 로그인 화면으로 돌려보내고 아무것도 저장하지 않는다', async () => {
    await seedStaff('fake-director');
    const { finish, session } = await login('fake-nobody');
    expect(finish.statusCode).toBe(302);
    expect(finish.headers.location).toBe('/?error=not_registered');
    expect(session).toBeUndefined();
    expect(await count('accounts')).toBe(1);
    expect(await count('account_identities')).toBe(1);
    expect(await count('sessions')).toBe(0);
  });

  it('state 쿠키가 없거나, state가 다르거나, 쿠키에 손을 댔으면 로그인되지 않는다', async () => {
    await seedStaff('fake-director');
    const url = (state: string) => `/auth/fake/callback?code=fake-director&state=${state}`;

    const noCookie = await app.inject({ method: 'GET', url: url('x') });
    expect(noCookie.statusCode).toBe(302);
    expect(noCookie.headers.location).toBe('/?error=failed');

    const start = await app.inject({ method: 'GET', url: '/auth/fake/start' });
    const state = cookieOf(start, STATE_COOKIE)!;
    const wrongState = await app.inject({ method: 'GET', url: url('wrong'), cookies: { [STATE_COOKIE]: state.value } });
    expect(wrongState.headers.location).toBe('/?error=failed');

    // 서명 없이 직접 만든 쿠키
    const forged = Buffer.from(JSON.stringify({ state: 'x', provider: 'fake', returnTo: '/app' })).toString(
      'base64url',
    );
    const tampered = await app.inject({ method: 'GET', url: url('x'), cookies: { [STATE_COOKIE]: forged } });
    expect(tampered.headers.location).toBe('/?error=failed');

    expect(await count('sessions')).toBe(0);
  });

  it('제공자에서 그만두면 로그인 화면으로 돌아온다', async () => {
    const start = await app.inject({ method: 'GET', url: '/auth/fake/start' });
    const state = cookieOf(start, STATE_COOKIE)!;
    const res = await app.inject({
      method: 'GET',
      url: '/auth/fake/callback?error=access_denied',
      cookies: { [STATE_COOKIE]: state.value },
    });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/?error=cancelled');
  });

  it('제공자가 계정을 확인해 주지 않으면 로그인되지 않는다', async () => {
    // 가짜 제공자는 모양이 틀린 code를 거절한다
    const { finish, session } = await login('BAD CODE');
    expect(finish.statusCode).toBe(302);
    expect(finish.headers.location).toBe('/?error=failed');
    expect(session).toBeUndefined();
  });

  it('다시 로그인하면 같은 브라우저의 이전 로그인 기록은 지운다', async () => {
    await seedStaff('fake-director');
    const first = await login('fake-director');
    const second = await login('fake-director', { cookies: { [SESSION_COOKIE]: first.session!.value } });
    expect(second.session!.value).not.toBe(first.session!.value);
    const { rows } = await db.query('SELECT token_hash FROM sessions');
    expect(rows).toEqual([{ token_hash: sha256(second.session!.value) }]);
  });
});

describe('내 계정', () => {
  it('로그인하지 않으면 401', async () => {
    const res = await me();
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('UNAUTHENTICATED');
    expect(contractErrors('Error', res.json())).toBeNull();
  });

  it('모르는 쿠키 값은 401', async () => {
    await seedStaff('fake-director');
    await login('fake-director');
    const res = await me({ [SESSION_COOKIE]: 'not-a-real-token' });
    expect(res.statusCode).toBe(401);
  });

  it('로그인한 계정과 학원에서의 역할을 준다', async () => {
    const { accountId, academyId } = await seedStaff('fake-director');
    const { session } = await login('fake-director');
    const res = await me({ [SESSION_COOKIE]: session!.value });
    expect(res.statusCode).toBe(200);
    expect(contractErrors('Me', res.json())).toBeNull();
    expect(res.json()).toEqual({ accountId, memberships: [{ academyId, role: 'director' }] });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('강사는 teacher 역할로 보인다', async () => {
    const { academyId } = await seedStaff('fake-teacher', 'teacher');
    const { session } = await login('fake-teacher');
    const res = await me({ [SESSION_COOKIE]: session!.value });
    expect(res.json().memberships).toEqual([{ academyId, role: 'teacher' }]);
  });
});

describe('로그인 유지 (마지막으로 쓴 뒤 30일)', () => {
  it('쓸 때마다 마지막으로 쓴 시각과 쿠키의 기한을 새로 한다', async () => {
    await seedStaff('fake-director');
    const { session } = await login('fake-director');
    await db.query(`UPDATE sessions SET last_used_at = now() - interval '29 days'`);

    const res = await me({ [SESSION_COOKIE]: session!.value });
    expect(res.statusCode).toBe(200);
    expect(cookieOf(res, SESSION_COOKIE)).toMatchObject({
      value: session!.value,
      maxAge: THIRTY_DAYS,
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
    });
    const { rows } = await db.query(`SELECT last_used_at > now() - interval '1 minute' AS fresh FROM sessions`);
    expect(rows).toEqual([{ fresh: true }]);
  });

  it('30일 넘게 쓰지 않으면 로그인이 끝나고 기록을 지운다', async () => {
    await seedStaff('fake-director');
    const { session } = await login('fake-director');
    await db.query(`UPDATE sessions SET last_used_at = now() - interval '30 days 1 minute'`);

    const res = await me({ [SESSION_COOKIE]: session!.value });
    expect(res.statusCode).toBe(401);
    expect(cookieOf(res, SESSION_COOKIE)!.value).toBe('');
    expect(await count('sessions')).toBe(0);
  });

  it('로그인할 때 기한이 지난 다른 기록도 지운다', async () => {
    const { accountId } = await seedStaff('fake-director');
    await db.query(
      `INSERT INTO sessions (token_hash, account_id, last_used_at) VALUES ($1, $2, now() - interval '40 days')`,
      ['0'.repeat(64), accountId],
    );
    await login('fake-director');
    expect(await count('sessions')).toBe(1);
  });
});

describe('로그아웃', () => {
  it('로그인 기록과 쿠키를 지운다', async () => {
    await seedStaff('fake-director');
    const { session } = await login('fake-director');
    const cookies = { [SESSION_COOKIE]: session!.value };

    const out = await app.inject({ method: 'POST', url: '/auth/logout', cookies, headers: { origin: WEB_ORIGIN } });
    expect(out.statusCode).toBe(204);
    expect(cookieOf(out, SESSION_COOKIE)!.value).toBe('');
    expect(await count('sessions')).toBe(0);
    expect((await me(cookies)).statusCode).toBe(401);
  });

  it('로그인하지 않았어도 성공한다', async () => {
    const out = await app.inject({ method: 'POST', url: '/auth/logout' });
    expect(out.statusCode).toBe(204);
  });
});

describe('다른 주소에서 온 요청', () => {
  it('상태를 바꾸는 요청은 허용한 웹 주소에서 온 것만 받는다', async () => {
    await seedStaff('fake-director');
    const { session } = await login('fake-director');
    const evil = { origin: 'https://evil.example' };

    const logout = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      cookies: { [SESSION_COOKIE]: session!.value },
      headers: evil,
    });
    expect(logout.statusCode).toBe(403);
    expect(logout.json().code).toBe('FORBIDDEN_ORIGIN');
    expect(contractErrors('Error', logout.json())).toBeNull();
    expect(await count('sessions')).toBe(1);

    // 다른 모듈의 요청도 같이 막는다
    const create = await app.inject({ method: 'POST', url: '/academies', payload: { name: '가짜학원B' }, headers: evil });
    expect(create.statusCode).toBe(403);
    expect(await count('academies')).toBe(1);

    const allowed = await app.inject({
      method: 'POST',
      url: '/academies',
      payload: { name: '가짜학원B' },
      headers: { origin: WEB_ORIGIN },
    });
    expect(allowed.statusCode).toBe(201);
  });

  it('읽기만 하는 요청은 막지 않는다', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/providers', headers: { origin: 'https://evil.example' } });
    expect(res.statusCode).toBe(200);
  });
});

describe('https 웹 주소', () => {
  it('쿠키에 Secure 를 붙이고 이름 앞에 __Host- 를 붙인다', async () => {
    const secureApp = buildApp({
      db,
      auth: testAuth({ allowedOrigins: ['https://academy.example.test'], secureCookies: true }),
    });
    await secureApp.ready();
    try {
      const { accountId } = await seedStaff('fake-director');
      const { start, finish, session } = await login('fake-director', {
        target: secureApp,
        sessionCookie: SECURE_SESSION_COOKIE,
      });
      expect(new URL(start.headers.location as string).origin).toBe('https://academy.example.test');
      expect(cookieOf(start, STATE_COOKIE)).toMatchObject({ secure: true, httpOnly: true });
      expect(cookieOf(finish, SESSION_COOKIE)).toBeUndefined();
      expect(session).toMatchObject({ secure: true, httpOnly: true, sameSite: 'Lax', path: '/' });
      expect(session!.domain).toBeUndefined();

      const res = await me({ [SECURE_SESSION_COOKIE]: session!.value }, secureApp);
      expect(res.statusCode).toBe(200);
      expect(res.json().accountId).toBe(accountId);
      // 이름이 다른 쿠키로는 로그인되지 않는다
      expect((await me({ [SESSION_COOKIE]: session!.value }, secureApp)).statusCode).toBe(401);
    } finally {
      await secureApp.close();
    }
  });
});

describe('로그인 설정 없이 띄운 서버', () => {
  it('제공자가 없어 로그인할 수 없다', async () => {
    const bare = buildApp({ db });
    await bare.ready();
    try {
      const providers = await bare.inject({ method: 'GET', url: '/auth/providers' });
      expect(providers.json()).toEqual({ items: [] });
      expect((await bare.inject({ method: 'GET', url: '/auth/fake/start' })).statusCode).toBe(404);
    } finally {
      await bare.close();
    }
  });
});
