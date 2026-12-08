// 서버 로그에 남기는 것. 가짜 값만 쓴다 (규칙 1).
import { describe, expect, it } from 'vitest';
import { logSerializers } from '../../apps/api/src/app.ts';

describe('서버 로그', () => {
  it('요청은 방법과 경로만 남긴다 (쿼리에는 로그인 제공자가 준 일회용 값이 들어 있다)', () => {
    expect(logSerializers.req({ method: 'GET', url: '/auth/kakao/callback?code=fake-code&state=fake-state' })).toEqual({
      method: 'GET',
      url: '/auth/kakao/callback',
    });
  });

  it('DB 오류의 detail 은 남기지 않는다 (줄의 값이 들어 있다)', () => {
    const error = Object.assign(new Error('duplicate key value violates unique constraint "account_identities_pkey"'), {
      code: '23505',
      detail: 'Key (provider, subject)=(fake, fake-subject-12345) already exists.',
      table: 'account_identities',
    });
    const logged = logSerializers.err(error);
    expect(logged).toMatchObject({ type: 'Error', code: '23505', message: error.message });
    expect(JSON.stringify(logged)).not.toContain('fake-subject-12345');
  });
});
