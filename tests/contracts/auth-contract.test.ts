// 서버가 contracts/openapi/auth.yaml 의 모든 operation을 구현하는지,
// 계약 읽기가 쿼리 파라미터와 "로그인 필요" 표시를 읽는지 확인한다 (규칙 5).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { RETURN_PATH_PATTERN } from '../../apps/api/modules/auth/handlers.ts';
import { buildApp, registerContract } from '../../apps/api/src/app.ts';
import { type Contract, loadContract } from '../../apps/api/src/contract.ts';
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

describe('계약 묶어 등록하기', () => {
  const handlersFor = (c: Contract) => Object.fromEntries(c.operations.map((op) => [op.operationId, async () => ({})]));
  const authenticate = async () => {};

  it('핸들러가 빠진 계약을 묶어 등록하면 서버가 뜨지 않는다 (buildApp 이 등록하는 방식)', async () => {
    const app = Fastify();
    app.register(async (scope) => registerContract(scope, contract, {}));
    await expect(app.ready()).rejects.toThrow(/핸들러가 없다/);
  });

  it('두 계약에 같은 이름의 스키마(Error)가 있어, 따로 묶지 않으면 함께 등록할 수 없다', () => {
    const academies = loadContractChecker('academies.yaml').contract;
    expect(contract.schemas.map((schema) => schema.$id)).toContain('Error');
    expect(academies.schemas.map((schema) => schema.$id)).toContain('Error');

    const flat = Fastify();
    registerContract(flat, academies, handlersFor(academies), { authenticate });
    expect(() => registerContract(flat, contract, handlersFor(contract), { authenticate })).toThrow(/Error/);
  });
});

describe('돌아갈 경로', () => {
  it('계약의 ReturnPath 와 서버가 쓰는 식이 같다', () => {
    const schema = contract.schemas.find((candidate) => candidate.$id === 'ReturnPath');
    expect(schema?.pattern).toBe(RETURN_PATH_PATTERN);
  });
});

describe('계약 읽기: 로그인 필요 표시(security)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'academy-contract-'));
  let files = 0;
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  /** 작은 계약 파일을 만들어 읽는다. top 은 파일 맨 위, op 는 operation 안에 들어갈 줄이다. */
  function load({ top = '', op = '', parameters = '' } = {}): Contract {
    const file = join(dir, `contract-${++files}.yaml`);
    writeFileSync(
      file,
      [
        'openapi: 3.1.0',
        'info: { title: t, version: 0.0.0 }',
        top,
        'paths:',
        '  /x:',
        '    get:',
        '      operationId: getX',
        `      ${op}`,
        `      ${parameters}`,
        '      responses:',
        '        "204": { description: ok }',
        'components:',
        '  securitySchemes:',
        '    sessionCookie: { type: apiKey, in: cookie, name: s }',
      ].join('\n'),
    );
    return loadContract(file);
  }
  const secured = (c: Contract) => c.operations[0]!.secured;
  const LOGIN = 'security: [{ sessionCookie: [] }]';

  it('어디에도 적지 않으면 서버가 뜨지 않는다 (적는 것을 잊어 열려 버리지 않게)', () => {
    expect(() => load()).toThrow(/GET \/x: security 가 없다/);
  });

  it('operation 에 security 라고만 적고 값을 비우면 기본값으로 넘어가지 않고 서버가 뜨지 않는다', () => {
    expect(() => load({ top: LOGIN, op: 'security:' })).toThrow(/GET \/x: security 가 없다/);
    expect(() => load({ top: 'security: []', op: 'security:' })).toThrow(/GET \/x: security 가 없다/);
  });

  it('파일 맨 위의 기본값을 따르고, operation 에 적으면 그쪽을 따른다', () => {
    expect(secured(load({ top: LOGIN }))).toBe(true);
    expect(secured(load({ top: LOGIN, op: 'security: []' }))).toBe(false);
    expect(secured(load({ top: 'security: []', op: LOGIN }))).toBe(true);
    expect(secured(load({ op: 'security: [{}]' }))).toBe(false);
  });

  it('이름을 틀리게 적으면 서버가 뜨지 않는다', () => {
    expect(() => load({ op: 'security: [{ sesionCookie: [] }]' })).toThrow(/securitySchemes 에 없는 이름이다: sesionCookie/);
  });

  it('로그인이 있어도 되고 없어도 되는 표시는 받지 않는다', () => {
    expect(() => load({ op: 'security: [{}, { sessionCookie: [] }]' })).toThrow(/지원하지 않는다/);
  });

  it('서버가 검사하지 않는 자리(header, cookie)의 파라미터는 받지 않는다', () => {
    const header = 'parameters: [{ name: x-token, in: header, schema: { type: string } }]';
    expect(() => load({ op: 'security: []', parameters: header })).toThrow(/header 파라미터\(x-token\)는 지원하지 않는다/);
  });
});
