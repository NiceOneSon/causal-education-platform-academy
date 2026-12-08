// 서버가 contracts/openapi/auth.yaml 의 모든 operation을 구현하는지,
// 계약 읽기가 쿼리 파라미터와 "로그인 필요" 표시를 읽는지 확인한다 (규칙 5).
import Fastify from 'fastify';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { buildApp, registerContract } from '../../apps/api/src/app.ts';
import { loadContractChecker } from '../helpers/contract-checker.ts';

const { contract } = loadContractChecker('auth.yaml');

function operation(operationId: string) {
  const found = contract.operations.find((op) => op.operationId === operationId);
  if (!found) throw new Error(`계약에 없는 operation: ${operationId}`);
  return found;
}

describe('contracts/openapi/auth.yaml', () => {
  it('모든 operation에 서버 경로가 있다', async () => {
    const db = new pg.Pool(); // 연결하지 않는다
    const app = buildApp({ db });
    await app.ready();
    expect(contract.operations.map((op) => op.operationId).sort()).toEqual([
      'finishLogin',
      'getMe',
      'listAuthProviders',
      'logout',
      'startLogin',
    ]);
    for (const op of contract.operations) {
      expect(app.hasRoute({ method: op.method, url: op.url }), `${op.method} ${op.path}`).toBe(true);
    }
    await app.close();
    await db.end();
  });

  it('쿼리 파라미터를 요청 검사 스키마로 읽는다', () => {
    const start = operation('startLogin');
    expect(start.schema.params).toMatchObject({ required: ['provider'] });
    expect(start.schema.querystring).toMatchObject({
      type: 'object',
      properties: { returnTo: { $ref: 'ReturnPath#' }, loginHint: { type: 'string' } },
    });
    // 둘 다 없어도 되는 값이다
    expect(start.schema.querystring).not.toHaveProperty('required');
  });

  it('로그인이 필요한 operation을 표시한다', () => {
    expect(operation('getMe').secured).toBe(true);
    for (const id of ['listAuthProviders', 'startLogin', 'finishLogin', 'logout']) {
      expect(operation(id).secured, id).toBe(false);
    }
  });

  it('로그인이 필요한 operation이 있는데 로그인 확인이 없으면 서버가 뜨지 않는다', () => {
    const handlers = Object.fromEntries(contract.operations.map((op) => [op.operationId, async () => ({})]));
    expect(() => registerContract(Fastify(), contract, handlers)).toThrow(/로그인 확인/);
  });

  it('academies 계약에는 아직 로그인이 필요한 operation이 없다', () => {
    const academies = loadContractChecker('academies.yaml').contract;
    expect(academies.operations.filter((op) => op.secured)).toEqual([]);
  });
});
