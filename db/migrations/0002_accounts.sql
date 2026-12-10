-- 계정, 로그인 제공자 계정, 로그인 기록, 학원 구성원의 계정과 역할
-- 순수 SQL. 이미 적용된 파일은 고치지 않고 새 번호 파일을 더한다.
-- 저장하는 것: 로그인 제공자 이름과 제공자가 준 회원 번호, 로그인 기록(무작위 값의 해시와 시각), 역할.
-- 이름·별명·이메일·전화번호·기기 정보·IP는 저장하지 않는다.

-- 로그인할 수 있는 사람 하나. 누구인지는 다른 표가 이 계정을 가리켜 정한다 (원장·강사는 teachers).
CREATE TABLE accounts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 카카오·네이버 계정. 제공자가 준 회원 번호만 둔다.
CREATE TABLE account_identities (
  provider   text NOT NULL CHECK (provider ~ '^[a-z]{1,20}$'),
  subject    text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 200),
  account_id uuid NOT NULL REFERENCES accounts (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject)
);

-- 로그인 기록. 쿠키에 준 무작위 값은 저장하지 않고 그 해시(sha256)만 둔다.
-- 로그아웃하거나 마지막으로 쓴 뒤 기한이 지나면 줄을 지운다.
CREATE TABLE sessions (
  token_hash   text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  account_id   uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now()
);

-- 원장·강사는 계정으로 로그인한다. 원장(director)은 강사(teacher)가 하는 일에 관리가 더해진 역할이다.
-- 계정이 없는 줄(account_id 가 NULL)은 아직 로그인과 이어지지 않은 강사다.
ALTER TABLE teachers
  ADD COLUMN account_id uuid REFERENCES accounts (id),
  ADD COLUMN role text NOT NULL DEFAULT 'teacher' CHECK (role IN ('director', 'teacher')),
  ADD CONSTRAINT teachers_academy_account_key UNIQUE (academy_id, account_id);

CREATE INDEX account_identities_account_id_idx ON account_identities (account_id);
CREATE INDEX sessions_account_id_idx ON sessions (account_id);
CREATE INDEX sessions_last_used_at_idx ON sessions (last_used_at);
CREATE INDEX teachers_account_id_idx ON teachers (account_id);
