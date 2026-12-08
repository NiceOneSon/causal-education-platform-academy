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

  it('DB 오류는 종류와 걸린 제약 이름만 남긴다 (detail 과 메시지에는 줄의 값이 들어갈 수 있다)', () => {
    const duplicate = Object.assign(new Error('duplicate key value violates unique constraint "account_identities_pkey"'), {
      severity: 'ERROR',
      code: '23505',
      detail: 'Key (provider, subject)=(fake, fake-subject-12345) already exists.',
      constraint: 'account_identities_pkey',
      table: 'account_identities',
    });
    const logged = logSerializers.err(duplicate);
    expect(logged).toMatchObject({ type: 'Error', code: '23505', constraint: 'account_identities_pkey' });
    expect(JSON.stringify(logged)).not.toContain('fake-subject-12345');

    // 메시지에 넣으려던 값이 그대로 실리는 오류
    const badInput = Object.assign(new Error('invalid input syntax for type uuid: "fake-value-999"'), {
      severity: 'ERROR',
      code: '22P02',
    });
    const loggedInput = logSerializers.err(badInput);
    expect(loggedInput).toMatchObject({ code: '22P02' });
    expect(JSON.stringify(loggedInput)).not.toContain('fake-value-999');
    expect(loggedInput.stack).toContain('logging.test.ts');
  });

  it('DB 오류가 아니면 메시지를 그대로 남긴다', () => {
    const logged = logSerializers.err(new Error('계약에 없는 핸들러'));
    expect(logged).toMatchObject({ type: 'Error', message: '계약에 없는 핸들러' });
  });
});
