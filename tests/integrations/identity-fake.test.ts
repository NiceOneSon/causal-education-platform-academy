// 가짜 로그인 제공자. 개발·테스트에서만 쓰고, 실제 사람의 계정을 쓰지 않는다 (규칙 1).
import { describe, expect, it } from 'vitest';
import { createFakeIdentityProvider, IdentityProviderError } from '../../integrations/identity/src/index.ts';

describe('가짜 로그인 제공자', () => {
  const provider = createFakeIdentityProvider();

  it('이름은 fake 다', () => {
    expect(provider.id).toBe('fake');
  });

  it('로그인 주소는 돌아올 주소에 code와 state를 붙인 것이다 (바깥 서비스로 나가지 않는다)', () => {
    const url = provider.authorizationUrl({
      state: 'st-1',
      redirectUri: '/auth/fake/callback',
      loginHint: 'fake-teacher',
    });
    expect(url).toBe('/auth/fake/callback?code=fake-teacher&state=st-1');
  });

  it('힌트가 없으면 가짜 원장으로 로그인한다', () => {
    const url = new URL(
      provider.authorizationUrl({ state: 'a b', redirectUri: 'http://localhost:5173/api/auth/fake/callback' }),
    );
    expect(url.origin + url.pathname).toBe('http://localhost:5173/api/auth/fake/callback');
    expect(url.searchParams.get('code')).toBe('fake-director');
    expect(url.searchParams.get('state')).toBe('a b');
  });

  it('code를 그대로 회원 번호로 돌려준다', async () => {
    await expect(provider.resolveIdentity({ code: 'fake-teacher', redirectUri: '/x' })).resolves.toEqual({
      provider: 'fake',
      subject: 'fake-teacher',
    });
  });

  it('모양이 틀린 code는 거절한다', async () => {
    for (const code of ['', 'A B', '../x', 'x'.repeat(65), '가짜']) {
      await expect(provider.resolveIdentity({ code, redirectUri: '/x' })).rejects.toBeInstanceOf(
        IdentityProviderError,
      );
    }
  });
});
