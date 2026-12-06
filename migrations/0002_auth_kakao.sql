-- Migration 0002: 카카오 로그인 추가(2026-12-06 사용자 결정 — Apple은 유료라 보류하고 Google + 카카오로 시작).
-- 설계서 v1.0 §8은 Google/Apple만 두었다. auth_identities.provider CHECK에 'KAKAO'를 더한다.
-- SQLite는 CHECK를 바꿀 수 없으므로 같은 정의로 새 테이블을 만들어 옮기고, 이 테이블의 트리거 2개를 다시 만든다.
-- auth_identities를 참조하는 다른 테이블·트리거는 없다. 나머지 규칙(이메일 자동 병합 금지 등)은 그대로.

CREATE TABLE auth_identities_new (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  provider TEXT NOT NULL CHECK (provider IN ('GOOGLE','APPLE','KAKAO')),
  provider_subject TEXT NOT NULL CHECK(length(provider_subject)>0),
  linked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(provider,provider_subject),
  UNIQUE(user_id,provider)
) STRICT;

INSERT INTO auth_identities_new (id, user_id, provider, provider_subject, linked_at)
SELECT id, user_id, provider, provider_subject, linked_at FROM auth_identities;

DROP TABLE auth_identities;
ALTER TABLE auth_identities_new RENAME TO auth_identities;

CREATE TRIGGER auth_identities_no_replace_id BEFORE INSERT ON auth_identities
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM auth_identities WHERE id=NEW.id);
END;

CREATE TRIGGER auth_identities_no_replace_alt BEFORE INSERT ON auth_identities
BEGIN
SELECT RAISE(ABORT,'existing alternate identity') WHERE EXISTS(SELECT 1 FROM auth_identities WHERE (provider=NEW.provider AND provider_subject=NEW.provider_subject) OR (user_id=NEW.user_id AND provider=NEW.provider));
END;
