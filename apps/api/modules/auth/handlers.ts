// contracts/openapi/auth.yaml 의 operationId 마다 핸들러 하나.
// 로그인 흐름: 시작(state 쿠키 + 제공자로 보냄) → 제공자 → 끝내기(state 확인 → 회원 번호로 계정 찾기 → 로그인 기록).
// 가입하지 않은 회원 번호는 저장하지 않는다. 가입과 초대는 다른 모듈이 맡는다.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { operations } from '@academy/contracts/auth';
import {
  clearSessionCookie,
  cookieAttributes,
  cookieName,
  hashSessionToken,
  newSessionToken,
  requireAuth,
  type ResolvedAuthOptions,
  sessionCookieName,
  setSessionCookie,
  STAFF_SESSION_IDLE_DAYS,
} from '../../src/auth.ts';
import { HttpError, type Handlers, notFound } from '../../src/http.ts';
import type { AuthRepository } from './repository.ts';

type Params<Op extends keyof operations> = operations[Op]['parameters']['path'];
type Query<Op extends keyof operations> = NonNullable<operations[Op]['parameters']['query']>;

const LOGIN_STATE_MAX_AGE_SECONDS = 10 * 60;

/** 계약의 ReturnPath 와 같은 식이다 (tests/contracts/auth-contract.test.ts 가 같은지 확인한다). */
export const RETURN_PATH_PATTERN = '^/(?!/)[\\x21-\\x5b\\x5d-\\x7e]*$';
const RETURN_PATH = new RegExp(RETURN_PATH_PATTERN);

/**
 * 같은 주소 안의 웹 경로인가. 다른 사이트로 보내는 값(//host, 역슬래시)은 받지 않는다.
 * Location 헤더에 그대로 실리므로 공백·제어 문자·ASCII 밖 글자도 받지 않는다.
 */
const isSafeReturnPath = (path: unknown): path is string =>
  typeof path === 'string' && path.length <= 200 && RETURN_PATH.test(path);

/**
 * 로그인을 시작한 브라우저가 끝낼 때까지 서명된 쿠키로 들고 있는 값.
 * 쿠키 하나를 쓰므로 두 탭에서 동시에 로그인을 시작하면 먼저 시작한 쪽은 끝낼 수 없다.
 */
interface LoginState {
  state: string;
  provider: string;
  returnTo: string;
  /** 제공자에게 준 돌아올 주소. 끝낼 때 같은 값을 다시 준다. */
  redirectUri: string;
  /** 만든 시각(ms). 쿠키의 기한은 브라우저만 지키므로 서버도 따로 확인한다. */
  issuedAt: number;
}

const encodeLoginState = (value: LoginState): string => Buffer.from(JSON.stringify(value)).toString('base64url');

function decodeLoginState(raw: string): LoginState | null {
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<LoginState> | null;
    if (
      typeof value?.state === 'string' &&
      typeof value.provider === 'string' &&
      typeof value.redirectUri === 'string' &&
      typeof value.issuedAt === 'number' &&
      isSafeReturnPath(value.returnTo)
    ) {
      return {
        state: value.state,
        provider: value.provider,
        returnTo: value.returnTo,
        redirectUri: value.redirectUri,
        issuedAt: value.issuedAt,
      };
    }
  } catch {
    // 모양이 틀린 쿠키는 없는 것으로 본다.
  }
  return null;
}

function sameValue(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Host 헤더가 그 웹 주소의 것인가. 대문자와 기본 포트(:80, :443)는 같은 것으로 본다. */
function isHostOf(origin: string, host: string): boolean {
  const url = new URL(origin);
  try {
    return new URL(`${url.protocol}//${host}`).host === url.host;
  } catch {
    return false;
  }
}

export function createAuthHandlers(repo: AuthRepository, config: ResolvedAuthOptions) {
  const providers = new Map(config.providers.map((p) => [p.id, p]));
  // 로그인 쿠키와 같은 방식으로 이름을 붙인다. https 에서는 다른 하위 도메인이 이 쿠키를 심어
  // 남의 로그인을 끝내게 만들 수 없다.
  const stateCookie = cookieName(config, 'academy_login_state');
  const stateCookieAttributes = cookieAttributes(config);

  const requireProvider = (id: string) => {
    const provider = providers.get(id);
    if (!provider) throw notFound('로그인 제공자');
    return provider;
  };

  /**
   * 요청이 들어온 웹 주소. 허용한 주소가 하나면 그 주소다. 여럿이면 Host 가 그 가운데 하나여야 한다.
   * Host 는 보내는 쪽이 정하는 값이라, 허용한 주소 가운데서 고르는 데만 쓴다.
   */
  const webOrigin = (request: FastifyRequest): string => {
    if (config.allowedOrigins.length <= 1) return config.allowedOrigins[0] ?? '';
    const host = request.headers.host ?? '';
    const origin = config.allowedOrigins.find((candidate) => isHostOf(candidate, host));
    if (!origin) throw new HttpError(400, 'UNKNOWN_HOST', '허용한 웹 주소로 들어온 요청이 아니다');
    return origin;
  };

  const backToLogin = (reply: FastifyReply, reason: 'not_registered' | 'cancelled' | 'failed') =>
    reply.redirect(`${config.loginPath}${config.loginPath.includes('?') ? '&' : '?'}error=${reason}`);

  const handlers = {
    async listAuthProviders() {
      return { items: config.providers.map((p) => ({ id: p.id })) };
    },

    async startLogin(request, reply) {
      const provider = requireProvider((request.params as Params<'startLogin'>).provider);
      const query = request.query as Query<'startLogin'>;
      const returnTo = query.returnTo ?? config.afterLoginPath;
      // 계약의 스키마가 먼저 걸러 주지만, 다른 사이트로 보내지 않는 것은 여기서도 확인한다.
      if (!isSafeReturnPath(returnTo)) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'returnTo 는 같은 주소 안의 경로여야 한다');
      }
      const redirectUri = `${webOrigin(request)}${config.publicApiPath}/auth/${provider.id}/callback`;
      const state = randomBytes(16).toString('base64url');
      reply.header('cache-control', 'no-store');
      reply.setCookie(
        stateCookie,
        encodeLoginState({ state, provider: provider.id, returnTo, redirectUri, issuedAt: Date.now() }),
        { ...stateCookieAttributes, maxAge: LOGIN_STATE_MAX_AGE_SECONDS, signed: true },
      );
      return reply.redirect(provider.authorizationUrl({ state, redirectUri, loginHint: query.loginHint }));
    },

    async finishLogin(request, reply) {
      const provider = requireProvider((request.params as Params<'finishLogin'>).provider);
      const query = request.query as Query<'finishLogin'>;
      reply.header('cache-control', 'no-store');

      // 서명이 맞지 않는 쿠키는 없는 것으로 본다. 쓰고 나면 브라우저에서 지운다.
      // 서버는 쓴 state 를 따로 기억하지 않는다. 같은 값을 다시 쓰는 것은 10분 기한과 제공자의 일회용 code 가 막는다.
      const raw = request.cookies[stateCookie];
      const unsigned = raw ? request.unsignCookie(raw) : null;
      const pending = unsigned?.valid && unsigned.value ? decodeLoginState(unsigned.value) : null;
      reply.clearCookie(stateCookie, stateCookieAttributes);

      // 제공자에서 그만둔 것만 cancelled 로 알린다. 그 밖의 실패는 failed 다.
      if (query.error) return backToLogin(reply, query.error === 'access_denied' ? 'cancelled' : 'failed');

      const age = pending ? Date.now() - pending.issuedAt : Number.NaN;
      if (
        !pending ||
        pending.provider !== provider.id ||
        !(age >= 0 && age <= LOGIN_STATE_MAX_AGE_SECONDS * 1000) ||
        !query.state ||
        !sameValue(pending.state, query.state) ||
        !query.code
      ) {
        return backToLogin(reply, 'failed');
      }

      let subject: string;
      try {
        const identity = await provider.resolveIdentity({ code: query.code, redirectUri: pending.redirectUri });
        if (identity.provider !== provider.id) throw new Error('다른 제공자의 이름으로 답했다');
        subject = identity.subject;
      } catch {
        // 회원 번호나 code 는 로그에 남기지 않는다.
        request.log.warn({ provider: provider.id }, '로그인 제공자가 계정을 확인해 주지 않았다');
        return backToLogin(reply, 'failed');
      }

      // 가입하지 않은 계정이면 아무것도 저장하지 않는다. 이미 다른 계정으로 로그인해 있었다면 그 로그인은 그대로 둔다.
      const accountId = await repo.findAccountByIdentity(provider.id, subject);
      if (!accountId) return backToLogin(reply, 'not_registered');

      // 같은 브라우저에 남아 있던 이전 로그인 기록은 지우고 새 값을 준다.
      const previous = request.cookies[sessionCookieName(config)];
      if (previous) await repo.deleteSession(hashSessionToken(previous));
      const token = newSessionToken();
      await repo.createSession(accountId, hashSessionToken(token), STAFF_SESSION_IDLE_DAYS);
      setSessionCookie(reply, config, token);
      return reply.redirect(pending.returnTo);
    },

    async logout(request, reply) {
      const token = request.cookies[sessionCookieName(config)];
      if (token) await repo.deleteSession(hashSessionToken(token));
      clearSessionCookie(reply, config);
      reply.header('cache-control', 'no-store');
      return reply.status(204).send();
    },

    async getMe(request) {
      const { accountId } = requireAuth(request);
      return { accountId, memberships: await repo.listMemberships(accountId) };
    },
  } satisfies Record<keyof operations, Handlers[string]>;

  return handlers;
}
