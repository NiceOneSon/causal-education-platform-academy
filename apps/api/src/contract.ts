// contracts/openapi/*.yaml 을 읽어 Fastify가 쓰는 요청 검사·응답 형식 스키마로 바꾼다.
// 계약이 원본이고, 서버는 여기서 만든 스키마를 그대로 쓴다.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

type Json = Record<string, unknown>;

export interface ContractOperation {
  operationId: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Fastify 경로 문법: /academies/:academyId */
  url: string;
  /** OpenAPI 경로 문법: /academies/{academyId} */
  path: string;
  /** 계약의 security 가 걸려 있으면 true. 로그인한 요청만 받는다. */
  secured: boolean;
  schema: { params?: Json; querystring?: Json; body?: Json; response: Record<string, Json> };
}

export interface Contract {
  /** Fastify addSchema 로 등록할 공용 스키마. $id 는 컴포넌트 이름이다. */
  schemas: Json[];
  operations: ContractOperation[];
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const SCHEMA_REF = '#/components/schemas/';
const OPENAPI_ONLY_KEYS = new Set(['examples', 'example']);

function rewriteSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(rewriteSchema);
  if (node === null || typeof node !== 'object') return node;
  const out: Json = {};
  for (const [key, value] of Object.entries(node)) {
    if (OPENAPI_ONLY_KEYS.has(key)) continue;
    if (key === '$ref' && typeof value === 'string' && value.startsWith(SCHEMA_REF)) {
      out.$ref = `${value.slice(SCHEMA_REF.length)}#`;
    } else {
      out[key] = rewriteSchema(value);
    }
  }
  return out;
}

function resolveRef(doc: Json, node: Json): Json {
  const ref = node.$ref;
  if (typeof ref !== 'string') return node;
  if (!ref.startsWith('#/')) throw new Error(`외부 $ref 는 지원하지 않는다: ${ref}`);
  let cur: unknown = doc;
  for (const part of ref.slice(2).split('/')) cur = (cur as Json)[part];
  if (!cur || typeof cur !== 'object') throw new Error(`찾을 수 없는 $ref: ${ref}`);
  return cur as Json;
}

/**
 * 로그인이 필요한 operation 인가.
 * 모든 operation 은 security 를 적어야 한다 (파일 맨 위의 기본값도 된다). 로그인 없이 받으면 security: [] 라고 적는다.
 * 적지 않았거나 이름을 틀리게 적으면 서버를 띄우지 않는다. 잊어서 열려 버리는 일이 없게 한다.
 */
function isSecured(declared: unknown, schemes: string[], where: string): boolean {
  if (!Array.isArray(declared)) {
    throw new Error(`${where}: security 가 없다. 로그인 없이 받는 operation 이면 security: [] 라고 적는다`);
  }
  const requirements = (declared as Json[]).map((requirement) => Object.keys(requirement));
  for (const name of requirements.flat()) {
    if (!schemes.includes(name)) throw new Error(`${where}: 계약의 securitySchemes 에 없는 이름이다: ${name}`);
  }
  const open = requirements.filter((names) => names.length === 0).length;
  if (open > 0 && open < requirements.length) {
    throw new Error(`${where}: 로그인이 있어도 되고 없어도 되는 security 는 지원하지 않는다`);
  }
  return requirements.length > 0 && open === 0;
}

function jsonSchemaOf(content: unknown): Json | undefined {
  const schema = (content as Json | undefined)?.['application/json'] as Json | undefined;
  return schema?.schema ? (rewriteSchema(schema.schema) as Json) : undefined;
}

export function loadContract(file: string | URL): Contract {
  const doc = parse(readFileSync(file, 'utf8')) as Json;
  const components = (doc.components ?? {}) as Json;
  const schemas = Object.entries((components.schemas ?? {}) as Json).map(([name, schema]) => ({
    $id: name,
    ...(rewriteSchema(schema) as Json),
  }));

  const securitySchemes = Object.keys((components.securitySchemes ?? {}) as Json);
  const operations: ContractOperation[] = [];
  for (const [path, rawItem] of Object.entries(doc.paths as Json)) {
    const item = rawItem as Json;
    const shared = ((item.parameters ?? []) as Json[]).map((p) => resolveRef(doc, p));
    for (const method of METHODS) {
      const op = item[method] as Json | undefined;
      if (!op) continue;
      const operationId = op.operationId;
      if (typeof operationId !== 'string') throw new Error(`${method} ${path}: operationId 가 없다`);

      const where = `${method.toUpperCase()} ${path}`;
      const params = [...shared, ...((op.parameters ?? []) as Json[]).map((p) => resolveRef(doc, p))];
      for (const p of params) {
        // 서버가 검사하지 않는 자리의 파라미터가 계약에만 있으면 계약과 서버가 어긋난다.
        if (p.in !== 'path' && p.in !== 'query') {
          throw new Error(`${where}: ${String(p.in)} 파라미터(${String(p.name)})는 지원하지 않는다`);
        }
      }
      const pathParams = params.filter((p) => p.in === 'path');
      const schema: ContractOperation['schema'] = { response: {} };
      if (pathParams.length) {
        schema.params = {
          type: 'object',
          required: pathParams.map((p) => p.name),
          properties: Object.fromEntries(pathParams.map((p) => [p.name, rewriteSchema(p.schema)])),
        };
      }
      const queryParams = params.filter((p) => p.in === 'query');
      if (queryParams.length) {
        const required = queryParams.filter((p) => p.required === true).map((p) => p.name);
        schema.querystring = {
          type: 'object',
          ...(required.length ? { required } : {}),
          properties: Object.fromEntries(queryParams.map((p) => [p.name, rewriteSchema(p.schema)])),
        };
      }
      if (op.requestBody) {
        schema.body = jsonSchemaOf(resolveRef(doc, op.requestBody as Json).content);
      }
      for (const [status, rawRes] of Object.entries((op.responses ?? {}) as Json)) {
        const body = jsonSchemaOf(resolveRef(doc, rawRes as Json).content);
        if (body) schema.response[status] = body;
      }

      operations.push({
        operationId,
        method: method.toUpperCase() as ContractOperation['method'],
        path,
        url: path.replace(/\{(\w+)\}/g, ':$1'),
        // operation 에 security 라고 적었으면 값이 비어 있어도 파일의 기본값으로 넘어가지 않는다.
        secured: isSecured('security' in op ? op.security : doc.security, securitySchemes, where),
        schema,
      });
    }
  }
  return { schemas, operations };
}
