# apps/web

원장·강사·학생·학부모 화면. React + Vite SPA. 빌드 결과는 정적 파일이고 nginx 이미지로 낸다.

- `/` : 로그인 전 첫 화면
- `/app` : 로그인 뒤 화면 자리 (비어 있음)

## 디자인 시스템

디자인 시스템(색·글꼴·간격 토큰과 기본 컴포넌트)은 `packages/design-system/`에 둔다(중앙 레포 D-064).
`src/styles.css`가 Tailwind와 그 토큰을 불러온다. 지금은 토큰만 있고 기본 부품은 아직 없다.
