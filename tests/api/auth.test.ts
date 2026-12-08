// 로그인, 로그인 기록, 내 계정. 가짜 로그인 제공자와 가짜 데이터만 쓴다 (규칙 1).
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../apps/api/src/app.ts';
import type { AuthOptions } from '../../apps/api/src/auth.ts';
import { createFakeIdentityProvider, type IdentityProvider } from '../../integrations/identity/src/index.ts';
import { loadContractChecker } from '../helpers/contract-checker.ts';
import { testDatabaseUrl } from '../helpers/test-db.ts';

const WEB_ORIGIN = 'http://academy.localhost:5173';
const SESSION_COOKIE = 'academy_session';
const SECURE_SESSION_COOKIE = '__Host-academy_session';
const STATE_COOKIE = 'academy_login_state';
const SECURE_STATE_COOKIE = '__Host-academy_login_state';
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
  stateCookie?: string;
  /** 웹 주소에서 API가 붙는 경로. 프록시가 하듯 이 앞부분을 떼고 서버에 보낸다. */
  apiPath?: string;
}

/** 가짜 제공자로 로그인을 처음부터 끝까지 한다. */
async function login(subject: string, options: LoginOptions = {}) {
  const target = options.target ?? app;
  const stateCookie = options.stateCookie ?? STATE_COOKIE;
  const params = new URLSearchParams({ loginHint: subject });
  if (options.returnTo) params.set('returnTo', options.returnTo);
  const start = await target.inject({ method: 'GET', url: `/auth/fake/start?${params}` });
  expect(start.statusCode).toBe(302);
  const state = cookieOf(start, stateCookie);
  expect(state, 'state 쿠키').toBeDefined();
  // 실제 제공자라면 여기서 제공자의 화면을 거친다. 가짜 제공자는 바로 돌아올 주소를 준다.
  const back = new URL(start.headers.location as string, WEB_ORIGIN);
  const apiPath = options.apiPath ?? '';
  expect(back.pathname.startsWith(`${apiPath}/auth/`), back.pathname).toBe(true);
  const finish = await target.inject({
    method: 'GET',
    url: back.pathname.slice(apiPath.length) + back.search,
    cookies: { ...options.cookies, [stateCookie]: state!.value },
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
    expect(state).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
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

  it('제공자가 다른 실패를 알려 주면 그만둔 것으로 보지 않는다', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/fake/callback?error=server_error' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/?error=failed');
  });

  it('state 는 맞는데 code 가 없으면 로그인되지 않는다', async () => {
    await seedStaff('fake-director');
    const start = await app.inject({ method: 'GET', url: '/auth/fake/start' });
    const state = new URL(start.headers.location as string).searchParams.get('state')!;
    const res = await app.inject({
      method: 'GET',
      url: `/auth/fake/callback?state=${state}`,
      cookies: { [STATE_COOKIE]: cookieOf(start, STATE_COOKIE)!.value },
    });
    expect(res.headers.location).toBe('/?error=failed');
    expect(await count('sessions')).toBe(0);
  });

  it('로그인을 시작한 지 10분이 지나면 끝낼 수 없다 (쿠키 값을 따로 들고 있어도)', async () => {
    await seedStaff('fake-director');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const start = await app.inject({ method: 'GET', url: '/auth/fake/start' });
      const back = new URL(start.headers.location as string);
      const cookies = { [STATE_COOKIE]: cookieOf(start, STATE_COOKIE)!.value };

      vi.setSystemTime(Date.now() + 10 * 60 * 1000 + 1000);
      const late = await app.inject({ method: 'GET', url: back.pathname + back.search, cookies });
      expect(late.headers.location).toBe('/?error=failed');
      expect(await count('sessions')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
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
    // 쓸모없는 쿠키는 지우게 한다
    expect(cookieOf(res, SESSION_COOKIE)).toMatchObject({ value: '', path: '/' });
    expect(await count('sessions')).toBe(1);
  });

  it('학원에 속하지 않은 계정은 빈 목록을 받는다', async () => {
    const account = await db.query<{ id: string }>('INSERT INTO accounts DEFAULT VALUES RETURNING id');
    const accountId = account.rows[0]!.id;
    await db.query(`INSERT INTO account_identities (provider, subject, account_id) VALUES ('fake', 'fake-alone', $1)`, [
      accountId,
    ]);
    const { session } = await login('fake-alone');
    const res = await me({ [SESSION_COOKIE]: session!.value });
    expect(res.statusCode).toBe(200);
    expect(contractErrors('Me', res.json())).toBeNull();
    expect(res.json()).toEqual({ accountId, memberships: [] });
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
        stateCookie: SECURE_STATE_COOKIE,
      });
      expect(new URL(start.headers.location as string).origin).toBe('https://academy.example.test');
      // 로그인 시작 쿠키도 다른 하위 도메인이 심을 수 없게 __Host- 를 붙인다
      expect(cookieOf(start, STATE_COOKIE)).toBeUndefined();
      expect(cookieOf(start, SECURE_STATE_COOKIE)).toMatchObject({ secure: true, httpOnly: true, path: '/' });
      expect(cookieOf(start, SECURE_STATE_COOKIE)!.domain).toBeUndefined();
      expect(cookieOf(finish, SECURE_STATE_COOKIE)).toMatchObject({ value: '', secure: true, path: '/' });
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

describe('웹 주소의 /api 아래에 붙은 서버 (기본 설정)', () => {
  it('돌아올 주소에 /api 를 붙이고, 프록시가 /api 를 떼고 넘기면 로그인이 끝난다', async () => {
    const proxied = buildApp({ db, auth: testAuth({ publicApiPath: undefined }) });
    await proxied.ready();
    try {
      await seedStaff('fake-director');
      const { start, finish, session } = await login('fake-director', { target: proxied, apiPath: '/api' });
      const back = new URL(start.headers.location as string);
      expect(back.origin + back.pathname).toBe(`${WEB_ORIGIN}/api/auth/fake/callback`);
      // 쿠키는 웹 주소 전체에서 보내야 /api 아래의 돌아올 주소로도 간다
      expect(cookieOf(start, STATE_COOKIE)!.path).toBe('/');
      expect(finish.headers.location).toBe('/app');
      expect(session).toBeDefined();
    } finally {
      await proxied.close();
    }
  });
});

describe('웹 주소가 여럿일 때', () => {
  const STAFF = 'http://academy.localhost:5173';
  const PARENT = 'http://parent.localhost:5173';

  it('요청이 들어온 주소로 돌려보내고, 모르는 주소로 들어온 요청은 받지 않는다', async () => {
    const multi = buildApp({ db, auth: testAuth({ allowedOrigins: [STAFF, PARENT] }) });
    await multi.ready();
    try {
      const start = (host: string) =>
        multi.inject({ method: 'GET', url: '/auth/fake/start', headers: { host } });

      expect(new URL((await start('parent.localhost:5173')).headers.location as string).origin).toBe(PARENT);
      expect(new URL((await start('ACADEMY.localhost:5173')).headers.location as string).origin).toBe(STAFF);

      const unknown = await start('evil.example');
      expect(unknown.statusCode).toBe(400);
      expect(unknown.json().code).toBe('UNKNOWN_HOST');
      expect(contractErrors('Error', unknown.json())).toBeNull();
      expect(cookieOf(unknown, STATE_COOKIE)).toBeUndefined();
    } finally {
      await multi.close();
    }
  });
});

describe('제공자가 여럿일 때', () => {
  /** 테스트용 두 번째 제공자. 받은 code 를 회원 번호로 돌려주되, 누가 확인했는지는 정해 준 대로 말한다. */
  const second = (claims: string): IdentityProvider => ({
    id: 'second',
    authorizationUrl: ({ state, redirectUri }) => `${redirectUri}?code=fake-director&state=${state}`,
    resolveIdentity: async ({ code }) => ({ provider: claims, subject: code }),
  });

  async function withProviders(provider: IdentityProvider, run: (target: FastifyInstance) => Promise<void>) {
    const target = buildApp({ db, auth: testAuth({ providers: [createFakeIdentityProvider(), provider] }) });
    await target.ready();
    try {
      await run(target);
    } finally {
      await target.close();
    }
  }

  it('한 제공자로 시작한 로그인을 다른 제공자의 주소로 끝낼 수 없다', async () => {
    await seedStaff('fake-director');
    await withProviders(second('second'), async (target) => {
      const start = await target.inject({ method: 'GET', url: '/auth/fake/start' });
      const state = new URL(start.headers.location as string).searchParams.get('state')!;
      const res = await target.inject({
        method: 'GET',
        url: `/auth/second/callback?code=fake-director&state=${state}`,
        cookies: { [STATE_COOKIE]: cookieOf(start, STATE_COOKIE)!.value },
      });
      expect(res.headers.location).toBe('/?error=failed');
      expect(await count('sessions')).toBe(0);
    });
  });

  it('제공자가 다른 제공자의 이름으로 답하면 로그인되지 않는다', async () => {
    await seedStaff('fake-director');
    await withProviders(second('fake'), async (target) => {
      const start = await target.inject({ method: 'GET', url: '/auth/second/start' });
      const back = new URL(start.headers.location as string);
      const res = await target.inject({
        method: 'GET',
        url: back.pathname + back.search,
        cookies: { [STATE_COOKIE]: cookieOf(start, STATE_COOKIE)!.value },
      });
      expect(res.headers.location).toBe('/?error=failed');
      expect(await count('sessions')).toBe(0);
    });
  });
});

describe('기한이 지난 로그인 기록 치우기', () => {
  it('로그인하는 사람이 없어도 한 시간마다 지운다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const sweeping = buildApp({ db, auth: testAuth() });
    try {
      await sweeping.ready();
      const { accountId } = await seedStaff('fake-director');
      await db.query(
        `INSERT INTO sessions (token_hash, account_id, last_used_at)
         VALUES ($1, $3, now() - interval '31 days'), ($2, $3, now())`,
        ['0'.repeat(64), '1'.repeat(64), accountId],
      );
      vi.advanceTimersByTime(60 * 60 * 1000);
      vi.useRealTimers();
      await expect.poll(() => count('sessions')).toBe(1);
      const { rows } = await db.query('SELECT token_hash FROM sessions');
      expect(rows).toEqual([{ token_hash: '1'.repeat(64) }]);
    } finally {
      vi.useRealTimers();
      await sweeping.close();
    }
  });
});

describe('없는 주소', () => {
  it('계약의 Error 모양으로 404 를 주고, 주소의 쿼리를 본문에 옮기지 않는다', async () => {
    const res = await app.inject({ method: 'GET', url: '/nope/callback?code=fake-code-123&state=fake-state' });
    expect(res.statusCode).toBe(404);
    expect(contractErrors('Error', res.json())).toBeNull();
    expect(res.json().code).toBe('NOT_FOUND');
    expect(res.body).not.toContain('fake-code-123');
  });
});

describe('로그아웃 요청의 본문', () => {
  it('JSON 이라고 하고 본문을 비우면 400 (계약에 적혀 있다). 본문 없이 보내면 된다', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { 'content-type': 'application/json' },
    });
    expect(res.statusCode).toBe(400);
    expect(contractErrors('Error', res.json())).toBeNull();
  });
});
