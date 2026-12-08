// contracts/openapi/auth.yaml 의 operationId 마다 핸들러 하나.
// 로그인 흐름: 시작(state 쿠키 + 제공자로 보냄) → 제공자 → 끝내기(state 확인 → 회원 번호로 계정 찾기 → 로그인 기록).
// 가입하지 않은 회원 번호는 저장하지 않는다. 가입과 초대는 다른 모듈이 맡는다.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { operations } from '@academy/contracts/auth';
import {
  clearSessionCookie,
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

const LOGIN_STATE_COOKIE = 'academy_login_state';
const LOGIN_STATE_MAX_AGE_SECONDS = 10 * 60;

/** 로그인을 시작한 브라우저가 끝낼 때까지 쿠키로 들고 있는 값 */
interface LoginState {
  state: string;
  provider: string;
  returnTo: string;
}

const encodeLoginState = (value: LoginState): string => Buffer.from(JSON.stringify(value)).toString('base64url');

function decodeLoginState(raw: string): LoginState | null {
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<LoginState> | null;
    if (
      typeof value?.state === 'string' &&
      typeof value.provider === 'string' &&
      typeof value.returnTo === 'string'
    ) {
      return { state: value.state, provider: value.provider, returnTo: value.returnTo };
    }
  } catch {
    // 모양이 틀린 쿠키는 없는 것으로 본다.
  }
  return null;
}

/**
 * 같은 주소 안의 웹 경로인가. 다른 사이트로 보내는 값(//host, 역슬래시)은 받지 않는다.
 * Location 헤더에 그대로 실리므로 공백·제어 문자·ASCII 밖 글자도 받지 않는다 (계약의 ReturnPath 와 같다).
 */
const isSafeReturnPath = (path: string): boolean =>
  path.length <= 200 && /^\/(?!\/)[\x21-\x5b\x5d-\x7e]*$/.test(path);

function sameValue(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createAuthHandlers(repo: AuthRepository, config: ResolvedAuthOptions) {
  const providers = new Map(config.providers.map((p) => [p.id, p]));
  const stateCookieAttributes = {
    path: `${config.publicApiPath}/auth`,
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.secureCookies,
  };

  const requireProvider = (id: string) => {
    const provider = providers.get(id);
    if (!provider) throw notFound('로그인 제공자');
    return provider;
  };

  /** 제공자가 사용자를 돌려보낼 주소. 허용한 웹 주소 가운데 요청이 들어온 주소를 쓴다 (없으면 첫 주소). */
  const redirectUri = (request: FastifyRequest, providerId: string): string => {
    const origin =
      config.allowedOrigins.find((o) => new URL(o).host === request.headers.host) ?? config.allowedOrigins[0] ?? '';
    return `${origin}${config.publicApiPath}/auth/${providerId}/callback`;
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
      const state = randomBytes(16).toString('base64url');
      reply.header('cache-control', 'no-store');
      reply.setCookie(LOGIN_STATE_COOKIE, encodeLoginState({ state, provider: provider.id, returnTo }), {
        ...stateCookieAttributes,
        maxAge: LOGIN_STATE_MAX_AGE_SECONDS,
        signed: true,
      });
      return reply.redirect(
        provider.authorizationUrl({
          state,
          redirectUri: redirectUri(request, provider.id),
          loginHint: query.loginHint,
        }),
      );
    },

    async finishLogin(request, reply) {
      const provider = requireProvider((request.params as Params<'finishLogin'>).provider);
      const query = request.query as Query<'finishLogin'>;
      reply.header('cache-control', 'no-store');

      // state 쿠키는 한 번만 쓴다. 서명이 맞지 않으면 없는 것으로 본다.
      const raw = request.cookies[LOGIN_STATE_COOKIE];
      const unsigned = raw ? request.unsignCookie(raw) : null;
      const pending = unsigned?.valid && unsigned.value ? decodeLoginState(unsigned.value) : null;
      reply.clearCookie(LOGIN_STATE_COOKIE, stateCookieAttributes);

      if (query.error) return backToLogin(reply, 'cancelled');
      if (
        !pending ||
        pending.provider !== provider.id ||
        !query.state ||
        !sameValue(pending.state, query.state) ||
        !query.code ||
        !isSafeReturnPath(pending.returnTo)
      ) {
        return backToLogin(reply, 'failed');
      }

      let subject: string;
      try {
        const identity = await provider.resolveIdentity({
          code: query.code,
          redirectUri: redirectUri(request, provider.id),
        });
        subject = identity.subject;
      } catch {
        // 회원 번호나 code 는 로그에 남기지 않는다.
        request.log.warn({ provider: provider.id }, '로그인 제공자가 계정을 확인해 주지 않았다');
        return backToLogin(reply, 'failed');
      }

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
