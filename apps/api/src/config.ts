// 서버 설정을 환경 변수에서 읽는다. 설정이 틀리면 서버를 띄우지 않는다.
import { createFakeIdentityProvider } from '@academy/integration-identity';
import type { AuthOptions } from './auth.ts';

export interface Config {
  databaseUrl: string;
  port: number;
  auth: AuthOptions;
}

type Env = Record<string, string | undefined>;

// 개발·테스트에서만 쓰는 값. 비밀이 아니다. NODE_ENV 가 development·test 일 때만 쓴다.
const DEV_SESSION_SECRET = 'dev-only-not-a-secret-dev-only-not-a-secret';
const DEV_WEB_ORIGIN = 'http://localhost:5173';
const DEV_HINT = '로컬 개발이면 NODE_ENV=development 로 띄운다 (npm run dev:api)';

/** 빈 값은 없는 것으로 본다. */
const read = (env: Env, key: string): string | undefined => env[key]?.trim() || undefined;

const list = (value: string): string[] =>
  value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

/** 경로 없는 웹 주소(origin)로 다듬는다. 끝의 / 와 대문자는 받아 준다. */
function parseOrigin(value: string): string {
  let url: URL | null = null;
  try {
    url = new URL(value);
  } catch {
    // 아래에서 같이 알린다.
  }
  if (
    !url ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error(`PUBLIC_ORIGINS 에는 경로 없는 웹 주소만 적는다 (예: https://academy.example): ${value}`);
  }
  return url.origin;
}

/** 이 컴퓨터 안에서만 열리는 웹 주소인가 */
function isLocalOrigin(origin: string): boolean {
  const { hostname } = new URL(origin);
  return hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '127.0.0.1' || hostname === '[::1]';
}

export function loadConfig(env: Env): Config {
  // 개발용 기본값(가짜 로그인 제공자, 로컬 웹 주소, 개발용 서명 값)은 NODE_ENV 가 development 나 test 라고
  // 적혀 있을 때만 쓴다. 그 밖의 값(production, staging, 빈 값, 오타)은 모두 운영 환경으로 본다.
  const mode = read(env, 'NODE_ENV');
  const devLike = mode === 'development' || mode === 'test';

  const databaseUrl = read(env, 'DATABASE_URL');
  if (!databaseUrl) throw new Error('DATABASE_URL 이 필요하다 (.env.example 참고)');

  const port = Number(read(env, 'PORT') ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`PORT 가 포트 번호가 아니다: ${env.PORT}`);

  const origins = list(read(env, 'PUBLIC_ORIGINS') ?? '');
  const allowedOrigins = (origins.length > 0 ? origins : devLike ? [DEV_WEB_ORIGIN] : []).map(parseOrigin);
  if (allowedOrigins.length === 0) {
    throw new Error(`PUBLIC_ORIGINS 에 웹 주소가 있어야 한다. ${DEV_HINT}`);
  }
  if (!devLike && allowedOrigins.some((origin) => !origin.startsWith('https://'))) {
    throw new Error(`PUBLIC_ORIGINS 는 모두 https 주소여야 한다. ${DEV_HINT}`);
  }

  // 개발용 서명 값과 가짜 로그인 제공자는 개발·테스트이고 웹 주소가 모두 이 컴퓨터 안의 주소일 때만 쓴다.
  // (개발용 서명 값은 레포에 적혀 있고, 가짜 제공자는 아무 회원 번호로나 로그인시킨다.)
  const localOnly = devLike && allowedOrigins.every(isLocalOrigin);

  const cookieSecret = read(env, 'SESSION_SECRET') ?? (localOnly ? DEV_SESSION_SECRET : '');
  if (cookieSecret.length < 32) {
    const why = devLike ? '웹 주소가 이 컴퓨터 밖의 주소면 개발용 값을 쓰지 않는다' : DEV_HINT;
    throw new Error(`SESSION_SECRET 은 32자 이상이어야 한다. ${why}`);
  }

  const fakeAllowed = localOnly;
  const providerNames = new Set(
    list(read(env, 'AUTH_PROVIDERS') ?? (fakeAllowed ? 'fake' : '')).map((name) => name.toLowerCase()),
  );
  const providers = [...providerNames].map((name) => {
    if (name === 'fake') {
      if (!devLike) {
        throw new Error('가짜 로그인 제공자는 NODE_ENV 가 development 나 test 일 때만 켤 수 있다 (AUTH_PROVIDERS)');
      }
      if (!fakeAllowed) {
        throw new Error(
          '가짜 로그인 제공자는 웹 주소가 모두 이 컴퓨터 안의 주소(localhost)일 때만 켤 수 있다 (PUBLIC_ORIGINS)',
        );
      }
      return createFakeIdentityProvider();
    }
    throw new Error(`알 수 없는 로그인 제공자: ${name} (AUTH_PROVIDERS)`);
  });

  return {
    databaseUrl,
    port,
    auth: {
      providers,
      cookieSecret,
      allowedOrigins,
      secureCookies: allowedOrigins.length > 0 && allowedOrigins.every((origin) => origin.startsWith('https://')),
    },
  };
}
