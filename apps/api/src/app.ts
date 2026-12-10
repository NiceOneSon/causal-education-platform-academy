import fastifyCookie from '@fastify/cookie';
import Fastify, { type FastifyInstance, type onRequestAsyncHookHandler } from 'fastify';
import type { Pool } from 'pg';
import { createAcademiesHandlers } from '../modules/academies/handlers.ts';
import { createAcademiesRepository } from '../modules/academies/repository.ts';
import { createAuthHandlers } from '../modules/auth/handlers.ts';
import { createAuthRepository } from '../modules/auth/repository.ts';
import { type AuthOptions, createAuthentication, resolveAuthOptions, STAFF_SESSION_IDLE_DAYS } from './auth.ts';
import { type Contract, loadContract } from './contract.ts';
import { HttpError, type Handlers } from './http.ts';

const CONTRACTS_DIR = new URL('../../../contracts/openapi/', import.meta.url);
const SESSION_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * 로그에 남길 것만 고른다.
 * 요청은 방법과 경로만 남긴다. 본문은 남기지 않고 (학생 이름 등이 들어갈 수 있다),
 * 쿼리와 보낸 쪽 주소(IP)도 남기지 않는다 (쿼리에는 로그인 제공자가 준 일회용 값이 들어 있다).
 * DB 오류는 종류(code)와 걸린 제약 이름만 남긴다. detail 과 메시지에는 줄의 값이나 넣으려던 값이 들어갈 수 있다.
 */
export const logSerializers = {
  req: (request: { method?: string; url?: string }) => ({
    method: request.method,
    url: request.url?.split('?')[0],
  }),
  err: (error: {
    name: string;
    message: string;
    stack?: string;
    code?: unknown;
    severity?: unknown;
    constraint?: unknown;
  }) => {
    // pg 가 던진 DB 오류는 severity 와 code 가 있다.
    if (typeof error.severity === 'string' && typeof error.code === 'string') {
      const frames = (error.stack ?? '').split('\n').filter((line) => line.trimStart().startsWith('at '));
      return {
        type: error.name,
        code: error.code,
        constraint: error.constraint,
        message: 'DB 오류',
        stack: frames.join('\n'),
      };
    }
    return { type: error.name, code: error.code, message: error.message, stack: error.stack ?? '' };
  },
};

export interface AppOptions {
  db: Pool;
  logger?: boolean;
  /** 로그인 설정. 없으면 로그인 제공자 없이 뜬다 (아무도 로그인할 수 없다). */
  auth?: AuthOptions;
}

export interface RegisterContractOptions {
  /** 계약에서 로그인이 필요한 operation 앞에 붙일 로그인 확인. 요청 본문을 읽기 전에 돈다. */
  authenticate?: onRequestAsyncHookHandler;
}

/**
 * 계약 파일마다 그 모듈의 핸들러를 붙인다.
 * 계약에 있는 operationId 에 핸들러가 없으면 시작하지 않는다 (규칙 5: 계약이 먼저다).
 * 계약이 로그인을 요구하는 operation 에는 로그인 확인을 붙이고, 붙일 것이 없으면 시작하지 않는다.
 */
export function registerContract(
  app: FastifyInstance,
  contract: Contract,
  handlers: Handlers,
  options: RegisterContractOptions = {},
): void {
  for (const schema of contract.schemas) app.addSchema(schema);
  for (const op of contract.operations) {
    const handler = handlers[op.operationId];
    if (!handler) throw new Error(`계약의 ${op.operationId} (${op.method} ${op.path}) 에 핸들러가 없다`);
    if (op.secured && !options.authenticate) {
      throw new Error(`계약의 ${op.operationId} (${op.method} ${op.path}) 는 로그인이 필요한데 로그인 확인이 없다`);
    }
    app.route({
      method: op.method,
      url: op.url,
      schema: op.schema,
      handler,
      ...(op.secured ? { onRequest: options.authenticate } : {}),
    });
  }
  const unknown = Object.keys(handlers).filter((id) => !contract.operations.some((op) => op.operationId === id));
  if (unknown.length) throw new Error(`계약에 없는 핸들러: ${unknown.join(', ')}`);
}

export function buildApp({ db, logger = false, auth }: AppOptions): FastifyInstance {
  const app = Fastify({
    logger: logger ? { level: 'info', serializers: logSerializers } : false,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) {
      return reply.status(error.statusCode).send({ code: error.code, message: error.message });
    }
    const e = error as { validation?: unknown; statusCode?: number; message: string };
    if (e.validation) {
      return reply.status(400).send({ code: 'VALIDATION_ERROR', message: e.message });
    }
    if (e.statusCode && e.statusCode < 500) {
      return reply.status(e.statusCode).send({ code: 'BAD_REQUEST', message: e.message });
    }
    request.log.error(error);
    return reply.status(500).send({ code: 'INTERNAL', message: '서버 오류' });
  });

  // 없는 주소. 기본 응답은 주소를 쿼리까지 본문과 로그에 그대로 싣는다. 경로만 남기고 계약의 Error 모양으로 답한다.
  app.setNotFoundHandler((request, reply) => {
    request.log.info({ path: request.url.split('?')[0] }, '없는 주소');
    return reply.status(404).send({ code: 'NOT_FOUND', message: '없는 주소다' });
  });

  const authOptions = resolveAuthOptions(auth);
  const authRepository = createAuthRepository(db);
  const { authenticate, guardOrigin } = createAuthentication(authRepository, authOptions);
  app.register(fastifyCookie, { secret: authOptions.cookieSecret });
  app.decorateRequest('auth', null);
  app.addHook('onRequest', guardOrigin);

  // 기한이 지난 로그인 기록은 로그인할 때 지우고, 로그인하는 사람이 없어도 한 시간마다 지운다.
  const sweep = setInterval(() => {
    authRepository.deleteExpiredSessions(STAFF_SESSION_IDLE_DAYS).catch((error: unknown) => app.log.error(error));
  }, SESSION_SWEEP_INTERVAL_MS);
  sweep.unref();
  app.addHook('onClose', async () => clearInterval(sweep));

  app.get('/health', async () => ({ status: 'ok' }));

  const modules: [file: string, handlers: Handlers][] = [
    ['academies.yaml', createAcademiesHandlers(createAcademiesRepository(db))],
    ['auth.yaml', createAuthHandlers(authRepository, authOptions)],
  ];
  for (const [file, handlers] of modules) {
    const contract = loadContract(new URL(file, CONTRACTS_DIR));
    // 계약마다 스키마 이름(Error 등)이 겹칠 수 있어 따로 묶어 등록한다.
    app.register(async (scope) => registerContract(scope, contract, handlers, { authenticate }));
  }

  return app;
}
