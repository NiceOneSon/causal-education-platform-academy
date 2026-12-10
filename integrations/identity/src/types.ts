// 로그인 제공자(카카오·네이버 등)와 주고받는 형식.
// 제공자에게서는 회원 번호만 받는다. 이름·별명·이메일·전화번호는 받지 않는다.

/** 제공자가 확인해 준 사람. */
export interface VerifiedIdentity {
  /** 제공자 이름 (IdentityProvider.id 와 같다) */
  provider: string;
  /** 제공자가 준 회원 번호. 사람을 알아볼 수 있는 글자가 아니다. */
  subject: string;
}

export interface AuthorizationRequest {
  /** 로그인을 시작한 브라우저가 맞는지 확인하는 무작위 값. 제공자가 그대로 돌려준다. */
  state: string;
  /** 제공자가 사용자를 돌려보낼 주소 */
  redirectUri: string;
  /** 제공자에게 넘기는 로그인 힌트 */
  loginHint?: string;
}

export interface CallbackInput {
  /** 제공자가 돌려준 일회용 값 */
  code: string;
  /** 로그인을 시작할 때 준 것과 같은 주소 */
  redirectUri: string;
}

export interface IdentityProvider {
  /** 주소에 쓰는 이름. 소문자 영문. 예: kakao, naver */
  readonly id: string;
  /** 사용자를 보낼 제공자의 로그인 주소 */
  authorizationUrl(request: AuthorizationRequest): string;
  /** 제공자가 돌려준 code 로 회원 번호를 확인한다. 확인하지 못하면 IdentityProviderError 를 던진다. */
  resolveIdentity(input: CallbackInput): Promise<VerifiedIdentity>;
}

/** 제공자가 계정을 확인해 주지 않았다. */
export class IdentityProviderError extends Error {
  override readonly name = 'IdentityProviderError';
}
