// 서버 설정 읽기. 가짜 로그인 제공자가 운영 환경에서 켜지지 않는지 확인한다.
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../apps/api/src/config.ts';

const DB = 'postgres://academy:academy@localhost:55432/academy_dev';
const SECRET = 's'.repeat(32);

describe('서버 설정', () => {
  it('개발 환경의 기본값은 가짜 로그인 제공자와 로컬 웹 주소다', () => {
    const config = loadConfig({ DATABASE_URL: DB });
    expect(config.databaseUrl).toBe(DB);
    expect(config.port).toBe(3000);
    expect(config.auth.providers.map((p) => p.id)).toEqual(['fake']);
    expect(config.auth.allowedOrigins).toEqual(['http://localhost:5173']);
    expect(config.auth.secureCookies).toBe(false);
    expect(config.auth.cookieSecret.length).toBeGreaterThanOrEqual(32);
  });

  it('DATABASE_URL 이 없으면 뜨지 않는다', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it('운영 환경에서는 가짜 로그인 제공자를 켤 수 없다', () => {
    const production = {
      NODE_ENV: 'production',
      DATABASE_URL: DB,
      SESSION_SECRET: SECRET,
      PUBLIC_ORIGINS: 'https://academy.example.test',
    };
    expect(() => loadConfig({ ...production, AUTH_PROVIDERS: 'fake' })).toThrow(/가짜 로그인 제공자/);
    expect(() => loadConfig({ ...production, AUTH_PROVIDERS: ' Fake ' })).toThrow(/가짜 로그인 제공자/);
    // 따로 켜지 않으면 운영 환경에는 제공자가 없다
    const config = loadConfig(production);
    expect(config.auth.providers).toEqual([]);
    expect(config.auth.secureCookies).toBe(true);
    expect(config.auth.cookieSecret).toBe(SECRET);
  });

  it('운영 환경에서는 쿠키 서명 값과 https 웹 주소가 있어야 한다', () => {
    const base = { NODE_ENV: 'production', DATABASE_URL: DB };
    const origins = 'https://academy.example.test';
    expect(() => loadConfig({ ...base, PUBLIC_ORIGINS: origins })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ ...base, SESSION_SECRET: 'short', PUBLIC_ORIGINS: origins })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ ...base, SESSION_SECRET: SECRET })).toThrow(/PUBLIC_ORIGINS/);
    expect(() => loadConfig({ ...base, SESSION_SECRET: SECRET, PUBLIC_ORIGINS: 'http://academy.example.test' })).toThrow(
      /https/,
    );
  });

  it('모르는 제공자 이름이나 주소가 아닌 값은 받지 않는다', () => {
    expect(() => loadConfig({ DATABASE_URL: DB, AUTH_PROVIDERS: 'fake,unknown' })).toThrow(/unknown/);
    expect(() => loadConfig({ DATABASE_URL: DB, PUBLIC_ORIGINS: 'http://localhost:5173/app' })).toThrow(/PUBLIC_ORIGINS/);
    expect(() => loadConfig({ DATABASE_URL: DB, PUBLIC_ORIGINS: 'localhost:5173' })).toThrow(/PUBLIC_ORIGINS/);
    expect(() => loadConfig({ DATABASE_URL: DB, PORT: 'abc' })).toThrow(/PORT/);
  });

  it('웹 주소가 모두 https 면 쿠키에 Secure 를 붙인다', () => {
    expect(loadConfig({ DATABASE_URL: DB, PUBLIC_ORIGINS: 'https://academy.localhost' }).auth.secureCookies).toBe(true);
    const mixed = loadConfig({ DATABASE_URL: DB, PUBLIC_ORIGINS: 'https://a.example.test, http://localhost:5173' });
    expect(mixed.auth.allowedOrigins).toEqual(['https://a.example.test', 'http://localhost:5173']);
    expect(mixed.auth.secureCookies).toBe(false);
  });
});
