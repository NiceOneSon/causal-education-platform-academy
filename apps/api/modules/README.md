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

가짜 제공자는 `NODE_ENV` 가 `development`·`test` 이고 웹 주소(`PUBLIC_ORIGINS`)가 모두 이 컴퓨터 안의 주소일 때만 켜진다.
그 밖의 값(production, staging, 빈 값)은 모두 운영 환경으로 보고, 가짜 제공자를 켜면 서버가 뜨지 않는다.

웹은 API를 자기 주소의 `/api` 아래에서 부른다(개발에서는 Vite가 `/api` 를 떼고 서버로 넘긴다, `apps/web/vite.config.ts`).
로그인 쿠키와 제공자가 돌려보낼 주소가 이 모양을 따른다. 운영에서 `/api` 를 어떻게 붙일지는 아직 정하지 않았다.
웹 주소가 여럿이면(`PUBLIC_ORIGINS`) 서버는 요청의 Host 로 어느 주소인지 가린다. 앞에 두는 프록시는 Host 를 바꾸지 않고
그대로 넘겨야 한다. Host 가 허용한 주소가 아니면 로그인을 시작할 수 없다(400).

## 계약에 적는 로그인 필요 표시

모든 operation 은 `security` 를 적는다(파일 맨 위의 기본값도 된다). 로그인 없이 받으면 `security: []` 라고 적는다.
적지 않았거나 이름을 틀리게 적으면 서버가 뜨지 않는다. 로그인이 필요한 operation 의 핸들러는 `requireAuth(request)` 로 계정을 꺼낸다.
`contracts/openapi/academies.yaml` 은 아직 `security: []` 다(초안). 로그인한 원장·강사만 쓰도록 바꿔야 한다.
