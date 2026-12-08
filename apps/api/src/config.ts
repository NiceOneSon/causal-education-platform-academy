// 서버 설정을 환경 변수에서 읽는다. 설정이 틀리면 서버를 띄우지 않는다.
import { createFakeIdentityProvider } from '@academy/integration-identity';
import type { AuthOptions } from './auth.ts';

export interface Config {
  databaseUrl: string;
  port: number;
  auth: AuthOptions;
}

type Env = Record<string, string | undefined>;

// 개발·테스트에서만 쓰는 값. 비밀이 아니다. 운영 환경에서는 SESSION_SECRET 이 없으면 뜨지 않는다.
const DEV_SESSION_SECRET = 'dev-only-not-a-secret-dev-only-not-a-secret';
const DEV_WEB_ORIGIN = 'http://localhost:5173';

const list = (value: string): string[] =>
  value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

function parseOrigin(value: string): string {
  let url: URL | null = null;
  try {
    url = new URL(value);
  } catch {
    // 아래에서 같이 알린다.
  }
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== value) {
    throw new Error(`PUBLIC_ORIGINS 의 값이 웹 주소(예: https://academy.example)가 아니다: ${value}`);
  }
  return url.origin;
}

export function loadConfig(env: Env): Config {
  const production = env.NODE_ENV === 'production';

  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL 이 필요하다 (.env.example 참고)');

  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`PORT 가 포트 번호가 아니다: ${env.PORT}`);

  const allowedOrigins = list(env.PUBLIC_ORIGINS ?? (production ? '' : DEV_WEB_ORIGIN)).map(parseOrigin);
  if (production && allowedOrigins.length === 0) {
    throw new Error('운영 환경에서는 PUBLIC_ORIGINS 에 웹 주소가 있어야 한다');
  }
  if (production && allowedOrigins.some((origin) => !origin.startsWith('https://'))) {
    throw new Error('운영 환경의 PUBLIC_ORIGINS 는 모두 https 주소여야 한다');
  }

  const cookieSecret = env.SESSION_SECRET ?? (production ? '' : DEV_SESSION_SECRET);
  if (cookieSecret.length < 32) throw new Error('SESSION_SECRET 은 32자 이상이어야 한다');

  const providerNames = new Set(list(env.AUTH_PROVIDERS ?? (production ? '' : 'fake')).map((n) => n.toLowerCase()));
  const providers = [...providerNames].map((name) => {
    if (name === 'fake') {
      // 가짜 제공자는 아무 회원 번호로나 로그인시킨다. 운영 환경에서는 절대 켜지 않는다.
      if (production) throw new Error('가짜 로그인 제공자는 운영 환경에서 켤 수 없다 (AUTH_PROVIDERS)');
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
