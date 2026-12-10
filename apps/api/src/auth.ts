// 로그인 상태(세션 쿠키)와 로그인 확인. 모든 모듈이 함께 쓴다.
// 쿠키에는 무작위 값만 두고, 서버에는 그 해시와 계정·시각만 둔다.
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { IdentityProvider } from '@academy/integration-identity';
import { HttpError } from './http.ts';

/** 원장·강사: 마지막으로 쓴 뒤 이 날수가 지나면 로그인이 끝난다. */
export const STAFF_SESSION_IDLE_DAYS = 30;
const SESSION_MAX_AGE_SECONDS = STAFF_SESSION_IDLE_DAYS * 24 * 60 * 60;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface AuthOptions {
  /** 켜 둔 로그인 제공자 */
  providers: IdentityProvider[];
  /** 로그인 시작 쿠키에 서명하는 값 */
  cookieSecret: string;
  /** 웹이 열리는 주소(origin). 상태를 바꾸는 요청은 이 주소에서 온 것만 받는다. */
  allowedOrigins: string[];
  /** 웹 주소에서 API가 붙는 경로. 기본 /api */
  publicApiPath?: string;
  /** 쿠키를 https 에서만 보내게 하고, 로그인 쿠키 이름 앞에 __Host- 를 붙인다. */
  secureCookies?: boolean;
  /** 로그인 화면의 웹 경로. 로그인하지 못하면 여기로 보낸다. 기본 / */
  loginPath?: string;
  /** 로그인 뒤 화면의 웹 경로. 기본 /app */
  afterLoginPath?: string;
}

export type ResolvedAuthOptions = Required<AuthOptions>;

export function resolveAuthOptions(options?: AuthOptions): ResolvedAuthOptions {
  return {
    providers: options?.providers ?? [],
    // 설정 없이 띄우면 띄울 때마다 새 값을 쓴다. 이때는 제공자도 없어 로그인되지 않는다.
    cookieSecret: options?.cookieSecret ?? randomBytes(32).toString('hex'),
    allowedOrigins: options?.allowedOrigins ?? [],
    publicApiPath: options?.publicApiPath ?? '/api',
    secureCookies: options?.secureCookies ?? false,
    loginPath: options?.loginPath ?? '/',
    afterLoginPath: options?.afterLoginPath ?? '/app',
  };
}

export interface AuthContext {
  accountId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** 로그인한 계정. 계약에서 로그인이 필요한 operation 에서만 값이 있다. */
    auth: AuthContext | null;
  }
}

export const newSessionToken = (): string => randomBytes(32).toString('base64url');
export const hashSessionToken = (token: string): string => createHash('sha256').update(token).digest('hex');

/**
 * 쿠키의 이름.
 * https 에서는 __Host- 를 붙인다. 브라우저는 이 이름의 쿠키를 Secure, Path=/, Domain 없음일 때만 받으므로
 * 주소를 하위 도메인으로 나눠도 다른 하위 도메인이 이 쿠키를 심거나 덮어쓸 수 없다.
 */
export function cookieName(config: Pick<ResolvedAuthOptions, 'secureCookies'>, base: string): string {
  return config.secureCookies ? `__Host-${base}` : base;
}

/** 쿠키를 주고 지울 때 같이 쓰는 속성 (지울 때도 같아야 브라우저가 같은 쿠키로 본다). __Host- 는 Path=/ 여야 한다. */
export function cookieAttributes(config: Pick<ResolvedAuthOptions, 'secureCookies'>) {
  return { path: '/', httpOnly: true, sameSite: 'lax' as const, secure: config.secureCookies };
}

/** 로그인 쿠키의 이름 */
export function sessionCookieName(config: Pick<ResolvedAuthOptions, 'secureCookies'>): string {
  return cookieName(config, 'academy_session');
}

export function setSessionCookie(reply: FastifyReply, config: ResolvedAuthOptions, token: string): void {
  reply.setCookie(sessionCookieName(config), token, {
    ...cookieAttributes(config),
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

export function clearSessionCookie(reply: FastifyReply, config: ResolvedAuthOptions): void {
  reply.clearCookie(sessionCookieName(config), cookieAttributes(config));
}

/** 로그인 확인이 쓰는 로그인 기록 저장소 */
export interface SessionStore {
  /** 기한 안의 기록이면 마지막으로 쓴 시각을 지금으로 하고 계정을 준다. 없거나 기한이 지났으면 null. */
  touchSession(tokenHash: string, idleDays: number): Promise<string | null>;
}

export function createAuthentication(sessions: SessionStore, config: ResolvedAuthOptions) {
  const cookieName = sessionCookieName(config);
  const allowedOrigins = new Set(config.allowedOrigins);

  return {
    /** 계약에서 로그인이 필요한 operation 앞에 붙는다. 로그인하지 않았으면 401. */
    async authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
      reply.header('cache-control', 'no-store');
      const token = request.cookies[cookieName];
      const accountId = token ? await sessions.touchSession(hashSessionToken(token), STAFF_SESSION_IDLE_DAYS) : null;
      if (!token || !accountId) {
        if (token) clearSessionCookie(reply, config);
        throw new HttpError(401, 'UNAUTHENTICATED', '로그인이 필요하다');
      }
      request.auth = { accountId };
      // 쓰는 동안에는 쿠키의 기한도 같이 늘린다.
      setSessionCookie(reply, config, token);
    },

    /**
     * 상태를 바꾸는 요청은 허용한 웹 주소에서 온 것만 받는다.
     * 다른 사이트가 로그인한 사람의 브라우저로 요청을 보내게 하는 것을 막는다.
     * 브라우저가 아닌 곳(테스트, 서버끼리)은 Origin 을 보내지 않으므로 그대로 받는다. 쿠키가 없으니 같은 위험이 없다.
     */
    async guardOrigin(request: FastifyRequest): Promise<void> {
      if (SAFE_METHODS.has(request.method)) return;
      const origin = request.headers.origin;
      if (origin !== undefined && !allowedOrigins.has(origin)) {
        throw new HttpError(403, 'FORBIDDEN_ORIGIN', '허용하지 않은 주소에서 온 요청이다');
      }
    },
  };
}

/** 로그인이 필요한 operation 의 핸들러에서 로그인한 계정을 꺼낸다. */
export function requireAuth(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new HttpError(401, 'UNAUTHENTICATED', '로그인이 필요하다');
  return request.auth;
}
