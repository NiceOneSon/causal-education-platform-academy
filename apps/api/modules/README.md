# apps/api/modules

| 모듈 | 하는 일 | 상태 |
|---|---|---|
| `academies/` | 학원, 반, 강사, 학생 등록 | 동작함 (계약: `contracts/openapi/academies.yaml`) |
| `auth/` | 로그인(로그인 제공자), 로그인 기록, 내 계정 | 동작함 (계약: `contracts/openapi/auth.yaml`). 카카오·네이버 제공자는 아직 없음 |
| `homework/` | 숙제 배정, 제출 저장 | 폴더만 |
| `item-bank/` | learning에서 배포된 문항 (읽기 전용) | 폴더만 |
| `results/` | learning 결과 저장·전달 | 폴더만 |
| `billing/` | 결제·구독 | 폴더만 |

모듈 하나는 `handlers.ts`(계약의 operationId 마다 핸들러)와 `repository.ts`(순수 SQL)로 만든다.
새 모듈은 `contracts/openapi/<모듈>.yaml` 을 먼저 쓰고 시작한다.

## 로컬에서 로그인해 보기 (가짜 로그인 제공자)

키가 없는 로컬·CI는 가짜 제공자로 로그인 흐름을 돌린다. `npm run db:seed` 로 가짜 원장·강사 계정을 넣고
서버(`npm run dev:api`)와 웹(`npm run dev:web`)을 띄운 뒤 브라우저에서 연다.

- 원장으로 로그인: http://localhost:5173/api/auth/fake/start?loginHint=fake-director
- 강사로 로그인: http://localhost:5173/api/auth/fake/start?loginHint=fake-teacher
- 로그인한 계정 보기: http://localhost:5173/api/me

가짜 제공자는 운영 환경(`NODE_ENV=production`)에서는 켤 수 없다. 서버가 뜨지 않는다.
