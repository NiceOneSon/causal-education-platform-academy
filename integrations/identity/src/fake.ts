// 개발·테스트용 가짜 로그인 제공자. 바깥 서비스에 붙지 않고, 실제 사람의 계정을 쓰지 않는다.
// 로그인 힌트를 그대로 가짜 회원 번호로 돌려준다. 운영 환경에서는 켜지 않는다 (서버 설정이 막는다).
import { type IdentityProvider, IdentityProviderError } from './types.ts';

const FAKE_SUBJECT = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface FakeIdentityProviderOptions {
  /** 힌트 없이 로그인하면 쓰는 가짜 회원 번호 */
  defaultSubject?: string;
}

export function createFakeIdentityProvider(options: FakeIdentityProviderOptions = {}): IdentityProvider {
  const defaultSubject = options.defaultSubject ?? 'fake-director';

  return {
    id: 'fake',

    // 실제 제공자는 자기 로그인 화면의 주소를 준다. 가짜는 그 화면 없이 바로 돌아올 주소를 준다.
    authorizationUrl({ state, redirectUri, loginHint }) {
      const query = new URLSearchParams({ code: loginHint ?? defaultSubject, state });
      return `${redirectUri}?${query}`;
    },

    async resolveIdentity({ code }) {
      if (!FAKE_SUBJECT.test(code)) throw new IdentityProviderError('가짜 회원 번호의 모양이 틀렸다');
      return { provider: 'fake', subject: code };
    },
  };
}
