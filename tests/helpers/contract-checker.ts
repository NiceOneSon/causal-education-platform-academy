// 계약(OpenAPI) 파일 하나를 읽어, 응답이 그 스키마와 맞는지 서버 바깥에서 따로 검사한다.
// 계약마다 스키마 이름(Error 등)이 겹칠 수 있어 파일마다 검사기를 따로 만든다.
import { Ajv } from 'ajv';
import addFormatsModule from 'ajv-formats';
import { loadContract } from '../../apps/api/src/contract.ts';

const addFormats = addFormatsModule as unknown as (ajv: Ajv) => Ajv;

export function loadContractChecker(file: string) {
  const contract = loadContract(new URL(`../../contracts/openapi/${file}`, import.meta.url));
  const ajv = new Ajv({ allErrors: true });
  addFormats(ajv);
  for (const schema of contract.schemas) ajv.addSchema(schema);

  return {
    contract,
    /** 값이 계약의 스키마와 맞으면 null, 아니면 틀린 곳을 적은 글. */
    errors(schemaName: string, value: unknown): string | null {
      const validate = ajv.getSchema(schemaName);
      if (!validate) throw new Error(`계약에 없는 스키마: ${schemaName}`);
      return validate(value) ? null : ajv.errorsText(validate.errors);
    },
  };
}
