// 로그인 전 첫 화면.
// 스타일은 이 레포 안의 디자인 시스템 패키지(중앙 레포 D-064)가 생기면 그 컴포넌트로 바꾼다.
const ROLES = ['원장', '강사', '학생', '학부모'] as const;

export function Landing() {
  return (
    <main>
      <h1>Causal Education Academy</h1>
      <p>학원 운영과 숙제 관리를 한곳에서.</p>
      <ul aria-label="이용 대상">
        {ROLES.map((role) => (
          <li key={role}>{role}</li>
        ))}
      </ul>
      <button type="button" disabled>
        로그인 (준비 중)
      </button>
    </main>
  );
}
