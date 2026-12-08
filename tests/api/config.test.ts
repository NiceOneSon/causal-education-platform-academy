// 서버 설정 읽기. 가짜 로그인 제공자와 개발용 기본값이 개발·테스트 밖에서 켜지지 않는지 확인한다.
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../apps/api/src/config.ts';

const DB = 'postgres://academy:academy@localhost:55432/academy_dev';
const SECRET = 's'.repeat(32);
const DEV = { NODE_ENV: 'development', DATABASE_URL: DB };
const PROD = {
  NODE_ENV: 'production',
  DATABASE_URL: DB,
  SESSION_SECRET: SECRET,
  PUBLIC_ORIGINS: 'https://academy.example.test',
};

const providerIds = (env: Record<string, string | undefined>) => loadConfig(env).auth.providers.map((p) => p.id);

describe('서버 설정', () => {
  it('개발·테스트 환경의 기본값은 가짜 로그인 제공자와 로컬 웹 주소다', () => {
    for (const mode of ['development', 'test']) {
      const config = loadConfig({ ...DEV, NODE_ENV: mode });
      expect(config.databaseUrl).toBe(DB);
      expect(config.port).toBe(3000);
      expect(config.auth.providers.map((p) => p.id)).toEqual(['fake']);
      expect(config.auth.allowedOrigins).toEqual(['http://localhost:5173']);
      expect(config.auth.secureCookies).toBe(false);
      expect(config.auth.cookieSecret.length).toBeGreaterThanOrEqual(32);
    }
  });

  it('DATABASE_URL 이 없으면 뜨지 않는다', () => {
    expect(() => loadConfig({ NODE_ENV: 'development' })).toThrow(/DATABASE_URL/);
  });

  it('운영 환경에서는 가짜 로그인 제공자를 켤 수 없다', () => {
    expect(() => loadConfig({ ...PROD, AUTH_PROVIDERS: 'fake' })).toThrow(/가짜 로그인 제공자는 NODE_ENV/);
    expect(() => loadConfig({ ...PROD, AUTH_PROVIDERS: ' Fake ' })).toThrow(/가짜 로그인 제공자는 NODE_ENV/);
    // 따로 켜지 않으면 운영 환경에는 제공자가 없다
    const config = loadConfig(PROD);
    expect(config.auth.providers).toEqual([]);
    expect(config.auth.secureCookies).toBe(true);
    expect(config.auth.cookieSecret).toBe(SECRET);
  });

  it('NODE_ENV 가 development·test 가 아니면 모두 운영 환경으로 본다 (빈 값, 오타, staging)', () => {
    for (const mode of [undefined, '', 'Production', 'production ', 'prod', 'staging', 'dev', 'Development']) {
      const env = { ...PROD, NODE_ENV: mode };
      const label = JSON.stringify(mode);
      expect(() => loadConfig({ ...env, AUTH_PROVIDERS: 'fake' }), label).toThrow(/가짜 로그인 제공자는 NODE_ENV/);
      // 기본으로도 켜지지 않고, 개발용 서명 값과 로컬 웹 주소도 쓰지 않는다
      expect(providerIds(env), label).toEqual([]);
      expect(() => loadConfig({ ...env, SESSION_SECRET: undefined }), label).toThrow(/SESSION_SECRET 은 32자 이상/);
      expect(() => loadConfig({ ...env, PUBLIC_ORIGINS: undefined }), label).toThrow(/PUBLIC_ORIGINS 에 웹 주소가 있어야/);
    }
  });

  it('운영 환경에서는 쿠키 서명 값과 https 웹 주소가 있어야 한다', () => {
    expect(() => loadConfig({ ...PROD, SESSION_SECRET: undefined })).toThrow(/SESSION_SECRET 은 32자 이상/);
    expect(() => loadConfig({ ...PROD, SESSION_SECRET: 'short' })).toThrow(/SESSION_SECRET 은 32자 이상/);
    expect(() => loadConfig({ ...PROD, PUBLIC_ORIGINS: undefined })).toThrow(/PUBLIC_ORIGINS 에 웹 주소가 있어야/);
    expect(() => loadConfig({ ...PROD, PUBLIC_ORIGINS: 'http://academy.example.test' })).toThrow(/모두 https 주소여야/);
    expect(() =>
      loadConfig({ ...PROD, PUBLIC_ORIGINS: 'https://academy.example.test,http://parent.example.test' }),
    ).toThrow(/모두 https 주소여야/);
  });

  it('가짜 로그인 제공자는 웹 주소가 모두 이 컴퓨터 안의 주소일 때만 켠다', () => {
    const lan = { ...DEV, PUBLIC_ORIGINS: 'http://192.168.0.10:5173', SESSION_SECRET: SECRET };
    // 바깥에서 열 수 있는 주소면 기본으로 켜지지 않고, 켜려고 해도 뜨지 않는다
    expect(providerIds(lan)).toEqual([]);
    expect(() => loadConfig({ ...lan, AUTH_PROVIDERS: 'fake' })).toThrow(/가짜 로그인 제공자는 웹 주소가 모두/);
    expect(() =>
      loadConfig({
        ...lan,
        PUBLIC_ORIGINS: 'http://localhost:5173,https://academy.example.test',
        AUTH_PROVIDERS: 'fake',
      }),
    ).toThrow(/가짜 로그인 제공자는 웹 주소가 모두/);
    // 이름만 localhost 로 시작하는 바깥 주소도 받지 않는다
    expect(() =>
      loadConfig({ ...lan, PUBLIC_ORIGINS: 'http://localhost.example.test', AUTH_PROVIDERS: 'fake' }),
    ).toThrow(/가짜 로그인 제공자는 웹 주소가 모두/);
    expect(providerIds({ ...DEV, PUBLIC_ORIGINS: 'http://academy.localhost:5173,http://127.0.0.1:5173' })).toEqual([
      'fake',
    ]);
  });

  it('개발용 서명 값도 웹 주소가 모두 이 컴퓨터 안의 주소일 때만 쓴다', () => {
    for (const origin of ['http://192.168.0.10:5173', 'https://staging.example.test']) {
      const env = { ...DEV, PUBLIC_ORIGINS: origin };
      expect(() => loadConfig(env), origin).toThrow(/SESSION_SECRET 은 32자 이상/);
      expect(() => loadConfig({ ...env, NODE_ENV: 'test' }), origin).toThrow(/SESSION_SECRET 은 32자 이상/);
      expect(loadConfig({ ...env, SESSION_SECRET: SECRET }).auth.cookieSecret).toBe(SECRET);
    }
  });

  it('모르는 제공자 이름이나 웹 주소가 아닌 값은 받지 않는다', () => {
    expect(() => loadConfig({ ...DEV, AUTH_PROVIDERS: 'fake,unknown' })).toThrow(/알 수 없는 로그인 제공자: unknown/);
    expect(() => loadConfig({ ...DEV, PUBLIC_ORIGINS: 'http://localhost:5173/app' })).toThrow(/경로 없는 웹 주소/);
    expect(() => loadConfig({ ...DEV, PUBLIC_ORIGINS: 'localhost:5173' })).toThrow(/경로 없는 웹 주소/);
    expect(() => loadConfig({ ...DEV, PUBLIC_ORIGINS: 'http://localhost:5173?x=1' })).toThrow(/경로 없는 웹 주소/);
    expect(() => loadConfig({ ...DEV, PORT: 'abc' })).toThrow(/PORT 가 포트 번호가 아니다/);
  });

  it('웹 주소는 끝의 / 와 대문자를 다듬어 받는다', () => {
    expect(loadConfig({ ...PROD, PUBLIC_ORIGINS: 'https://Academy.Example.test/' }).auth.allowedOrigins).toEqual([
      'https://academy.example.test',
    ]);
  });

  it('빈 값은 없는 것으로 본다', () => {
    for (const origins of ['  ', ',', ' , ']) {
      const config = loadConfig({ ...DEV, SESSION_SECRET: '', PUBLIC_ORIGINS: origins, AUTH_PROVIDERS: '', PORT: '' });
      expect(config.port).toBe(3000);
      expect(config.auth.providers.map((p) => p.id)).toEqual(['fake']);
      expect(config.auth.allowedOrigins).toEqual(['http://localhost:5173']);
      expect(config.auth.cookieSecret.length).toBeGreaterThanOrEqual(32);
    }
    // 운영 환경에서 쉼표만 적은 것도 없는 것이다
    expect(() => loadConfig({ ...PROD, PUBLIC_ORIGINS: ',' })).toThrow(/PUBLIC_ORIGINS 에 웹 주소가 있어야/);
  });

  it('웹 주소가 모두 https 면 쿠키에 Secure 를 붙인다', () => {
    expect(loadConfig({ ...DEV, PUBLIC_ORIGINS: 'https://academy.localhost' }).auth.secureCookies).toBe(true);
    const mixed = loadConfig({ ...DEV, PUBLIC_ORIGINS: 'https://academy.localhost, http://localhost:5173' });
    expect(mixed.auth.allowedOrigins).toEqual(['https://academy.localhost', 'http://localhost:5173']);
    expect(mixed.auth.secureCookies).toBe(false);
  });
});
