-- Migration 0001: design-file/family_bookkeeping_schema_v1_0.sql 원문 그대로 (sha256 5167aa7e7a047ca18c98a498def8be8726b4e4bc528df3002c7873facecc1f49)
-- 스키마를 바꿀 때는 이 파일을 고치지 말고 0002부터 새 마이그레이션을 추가한다.

-- Family bookkeeping v1.0 | clean-install schema, 32 tables.
-- Target: Cloudflare D1 SQLite dialect. Local SQLite validation is not a D1 deployment.
-- Do NOT apply over v0.6-v0.8. Use a new development DB and a migration manifest.
-- D1 enforces foreign keys; local SQLite clients MUST set PRAGMA foreign_keys=ON.
-- Trusted Workers must authenticate each request and derive actor/ledger from session.
-- SQL actor fields are assertions, not a substitute for caller authentication or RLS.
-- Use D1 batch() for multi-statement atomic operations; no explicit BEGIN/COMMIT here.
-- UTC timestamps use ISO-8601; accounting dates are local YYYY-MM-DD, amounts integer KRW.

-- Tables ordered by foreign-key dependencies (self references excluded).

CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE auth_identities (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  provider TEXT NOT NULL CHECK (provider IN ('GOOGLE','APPLE')),
  provider_subject TEXT NOT NULL CHECK(length(provider_subject)>0),
  linked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(provider,provider_subject),
  UNIQUE(user_id,provider)
) STRICT;

CREATE TABLE auth_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64),
  expires_at TEXT NOT NULL CHECK(julianday(expires_at) IS NOT NULL),
  revoked_at TEXT,
  last_seen_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE families (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE family_members (
  id TEXT PRIMARY KEY NOT NULL,
  family_id TEXT NOT NULL REFERENCES families(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('ADMIN','MEMBER')),
  status TEXT NOT NULL CHECK (status IN ('PENDING','ACTIVE','REJECTED','REMOVED')),
  UNIQUE(family_id,user_id)
) STRICT;

CREATE TABLE ledgers (
  id TEXT PRIMARY KEY NOT NULL,
  family_id TEXT REFERENCES families(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('PERSONAL','SHARED')),
  currency TEXT NOT NULL DEFAULT 'KRW' CHECK(currency='KRW'),
  timezone TEXT NOT NULL DEFAULT 'Asia/Seoul',
  source_closing_day INTEGER CHECK(source_closing_day BETWEEN 1 AND 31),
  reporting_period_policy TEXT NOT NULL DEFAULT 'CALENDAR_MONTH',
  created_by TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  migration_cutoff_date TEXT CHECK (migration_cutoff_date IS NULL OR (date(migration_cutoff_date,'+0 days') IS NOT NULL AND date(migration_cutoff_date,'+0 days')=migration_cutoff_date)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE ledger_members (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL DEFAULT 'MEMBER' CHECK (role IN ('ADMIN','MEMBER')),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACTIVE','REJECTED','REMOVED')),
  approved_by TEXT REFERENCES users(id),
  approved_at TEXT,
  UNIQUE(ledger_id,user_id),
  CHECK(status<>'ACTIVE' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE invitations (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64),
  invited_email TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  consumed_by TEXT REFERENCES users(id),
  revoked_at TEXT,
  CHECK(julianday(created_at) IS NOT NULL AND julianday(expires_at) IS NOT NULL AND abs(julianday(expires_at)-julianday(created_at)-7)<0.000001),
  CHECK((consumed_at IS NULL)=(consumed_by IS NULL)),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE accounts (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('ASSET','LIABILITY','EQUITY','INCOME','EXPENSE')),
  subtype TEXT NOT NULL DEFAULT 'GENERAL',
  parent_id TEXT,
  currency TEXT NOT NULL DEFAULT 'KRW' CHECK(currency='KRW'),
  is_postable INTEGER NOT NULL DEFAULT 1 CHECK(is_postable IN (0,1)),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','CLOSED','INACTIVE')),
  opened_on TEXT CHECK (opened_on IS NULL OR (date(opened_on,'+0 days') IS NOT NULL AND date(opened_on,'+0 days')=opened_on)),
  closed_on TEXT CHECK (closed_on IS NULL OR (date(closed_on,'+0 days') IS NOT NULL AND date(closed_on,'+0 days')=closed_on)),
  original_group TEXT,
  UNIQUE(ledger_id,code),
  CHECK(closed_on IS NULL OR opened_on IS NULL OR closed_on>=opened_on),
  CHECK(parent_id IS NULL OR parent_id<>id),
  FOREIGN KEY (ledger_id,parent_id) REFERENCES accounts(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE import_batches (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  source_type TEXT NOT NULL CHECK (source_type IN ('ONBLUR','BANK_EXCEL','CARD_EXCEL','SMS','KAKAO','MANUAL')),
  file_sha256 TEXT NOT NULL CHECK(length(file_sha256)=64),
  file_name TEXT,
  source_snapshot_date TEXT CHECK (source_snapshot_date IS NULL OR (date(source_snapshot_date,'+0 days') IS NOT NULL AND date(source_snapshot_date,'+0 days')=source_snapshot_date)),
  parser_version TEXT NOT NULL,
  imported_by TEXT NOT NULL REFERENCES users(id),
  state TEXT NOT NULL DEFAULT 'STAGED' CHECK (state IN ('STAGED','PROCESSING','COMPLETED','FAILED')),
  counts_json TEXT NOT NULL DEFAULT '{}' CHECK (counts_json IS NULL OR json_valid(counts_json)),
  completed_at TEXT,
  UNIQUE(ledger_id,source_type,file_sha256),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE import_profiles (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  institution TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('ONBLUR','BANK_EXCEL','CARD_EXCEL','SMS','KAKAO','MANUAL')),
  version INTEGER NOT NULL CHECK(version>0),
  column_mapping_json TEXT NOT NULL CHECK (column_mapping_json IS NULL OR json_valid(column_mapping_json)),
  date_format TEXT,
  sign_rule TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  UNIQUE(ledger_id,institution,source_type,version),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  actor_user_id TEXT REFERENCES users(id),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  before_json TEXT CHECK (before_json IS NULL OR json_valid(before_json)),
  after_json TEXT CHECK (after_json IS NULL OR json_valid(after_json)),
  reason TEXT,
  request_id TEXT,
  event_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE period_closings (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  period_start TEXT NOT NULL CHECK (period_start IS NULL OR (date(period_start,'+0 days') IS NOT NULL AND date(period_start,'+0 days')=period_start)),
  period_end TEXT NOT NULL CHECK (period_end IS NULL OR (date(period_end,'+0 days') IS NOT NULL AND date(period_end,'+0 days')=period_end)),
  status TEXT NOT NULL DEFAULT 'CLOSED' CHECK(status='CLOSED'),
  closed_by TEXT NOT NULL REFERENCES users(id),
  closed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  review_summary_json TEXT CHECK (review_summary_json IS NULL OR json_valid(review_summary_json)),
  CHECK(period_end>=period_start),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE backup_records (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  scope TEXT NOT NULL,
  object_key TEXT,
  checksum TEXT,
  schema_version TEXT NOT NULL,
  snapshot_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('PENDING','COMPLETED','FAILED','VERIFIED')),
  restore_tested_at TEXT,
  created_by TEXT REFERENCES users(id),
  CHECK(state NOT IN ('COMPLETED','VERIFIED') OR (object_key IS NOT NULL AND checksum IS NOT NULL)),
  CHECK(state<>'VERIFIED' OR restore_tested_at IS NOT NULL),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE migration_mappings (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  source_system TEXT NOT NULL,
  source_book_key TEXT NOT NULL,
  entity_kind TEXT NOT NULL CHECK (entity_kind IN ('ACCOUNT','CARD','CATEGORY','SUBCATEGORY','RECURRING','TRANSACTION','OPENING','MEMBER')),
  source_key TEXT NOT NULL,
  source_snapshot_key TEXT NOT NULL DEFAULT '',
  target_id TEXT,
  mapping_status TEXT NOT NULL DEFAULT 'PROPOSED' CHECK (mapping_status IN ('PROPOSED','REVIEW','CONFIRMED','EXCLUDED')),
  evidence_json TEXT NOT NULL DEFAULT '{}' CHECK (evidence_json IS NULL OR json_valid(evidence_json)),
  reviewed_by TEXT REFERENCES users(id),
  reviewed_at TEXT,
  UNIQUE(ledger_id,source_system,source_book_key,entity_kind,source_key,source_snapshot_key),
  CHECK(mapping_status<>'CONFIRMED' OR (target_id IS NOT NULL AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE bank_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  account_id TEXT NOT NULL,
  bank_name TEXT,
  alias TEXT NOT NULL,
  masked_number TEXT,
  owner_member_id TEXT,
  opened_on TEXT CHECK (opened_on IS NULL OR (date(opened_on,'+0 days') IS NOT NULL AND date(opened_on,'+0 days')=opened_on)),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','CLOSED','INACTIVE')),
  UNIQUE(ledger_id,account_id),
  FOREIGN KEY (ledger_id,account_id) REFERENCES accounts(ledger_id,id),
  FOREIGN KEY (ledger_id,owner_member_id) REFERENCES ledger_members(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE loans (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  account_id TEXT NOT NULL,
  lender_name TEXT,
  owner_member_id TEXT,
  loan_type TEXT NOT NULL,
  principal_original_minor INTEGER CHECK(principal_original_minor>=0),
  interest_rate_bps INTEGER CHECK(interest_rate_bps>=0),
  start_date TEXT CHECK (start_date IS NULL OR (date(start_date,'+0 days') IS NOT NULL AND date(start_date,'+0 days')=start_date)),
  maturity_date TEXT CHECK (maturity_date IS NULL OR (date(maturity_date,'+0 days') IS NOT NULL AND date(maturity_date,'+0 days')=maturity_date)),
  repayment_method TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','CLOSED','INACTIVE')),
  UNIQUE(ledger_id,account_id),
  CHECK(maturity_date IS NULL OR start_date IS NULL OR maturity_date>=start_date),
  FOREIGN KEY (ledger_id,account_id) REFERENCES accounts(ledger_id,id),
  FOREIGN KEY (ledger_id,owner_member_id) REFERENCES ledger_members(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE journal_entries (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  transaction_date TEXT NOT NULL CHECK (transaction_date IS NULL OR (date(transaction_date,'+0 days') IS NOT NULL AND date(transaction_date,'+0 days')=transaction_date)),
  transaction_time TEXT,
  title TEXT,
  memo TEXT,
  entry_kind TEXT NOT NULL DEFAULT 'NORMAL' CHECK (entry_kind IN ('OPENING','NORMAL','REVERSAL','ADJUSTMENT','MIGRATION_ADJUSTMENT')),
  origin TEXT NOT NULL DEFAULT 'MANUAL' CHECK (origin IN ('MANUAL','IMPORT','SYSTEM')),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PENDING','POSTED')),
  created_by TEXT NOT NULL REFERENCES users(id),
  actual_user_member_id TEXT,
  posted_at TEXT,
  posted_by TEXT REFERENCES users(id),
  reversed_entry_id TEXT,
  correction_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK((status='POSTED' AND posted_at IS NOT NULL AND posted_by IS NOT NULL) OR (status<>'POSTED' AND posted_at IS NULL AND posted_by IS NULL)),
  CHECK((entry_kind='REVERSAL')=(reversed_entry_id IS NOT NULL)),
  CHECK(reversed_entry_id IS NULL OR reversed_entry_id<>id),
  CHECK(entry_kind NOT IN ('REVERSAL','ADJUSTMENT','MIGRATION_ADJUSTMENT') OR length(trim(coalesce(correction_reason,'')))>0),
  FOREIGN KEY (ledger_id,actual_user_member_id) REFERENCES ledger_members(ledger_id,id),
  FOREIGN KEY (ledger_id,reversed_entry_id) REFERENCES journal_entries(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE source_transactions (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  import_batch_id TEXT,
  source_type TEXT NOT NULL CHECK (source_type IN ('ONBLUR','BANK_EXCEL','CARD_EXCEL','SMS','KAKAO','MANUAL')),
  record_kind TEXT NOT NULL DEFAULT 'TRANSACTION' CHECK (record_kind IN ('TRANSACTION','OPENING')),
  source_book_key TEXT,
  source_type_code TEXT,
  source_record_id TEXT,
  export_row_key TEXT,
  source_file_sha256 TEXT CHECK(length(source_file_sha256)=64),
  source_row_number INTEGER CHECK(source_row_number>=1),
  raw_payload_json TEXT NOT NULL CHECK (raw_payload_json IS NULL OR json_valid(raw_payload_json)),
  raw_amount_minor INTEGER,
  currency TEXT,
  transaction_date TEXT CHECK (transaction_date IS NULL OR (date(transaction_date,'+0 days') IS NOT NULL AND date(transaction_date,'+0 days')=transaction_date)),
  transaction_time TEXT,
  direction TEXT,
  merchant TEXT,
  source_account_key TEXT,
  payment_mode TEXT CHECK (payment_mode IN ('CREDIT','DEBIT','UNKNOWN')),
  fingerprint TEXT,
  review_status TEXT NOT NULL DEFAULT 'NEW' CHECK (review_status IN ('NEW','REVIEW','LINKED','IGNORED')),
  submitted_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK(source_type<>'ONBLUR' OR (source_book_key IS NOT NULL AND source_type_code IS NOT NULL AND source_file_sha256 IS NOT NULL AND source_row_number IS NOT NULL)),
  CHECK((source_file_sha256 IS NULL)=(source_row_number IS NULL)),
  FOREIGN KEY (ledger_id,import_batch_id) REFERENCES import_batches(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE classification_rules (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  priority INTEGER NOT NULL DEFAULT 100,
  source_type TEXT CHECK (source_type IN ('ONBLUR','BANK_EXCEL','CARD_EXCEL','SMS','KAKAO','MANUAL')),
  merchant_pattern TEXT,
  account_id TEXT,
  target_account_id TEXT NOT NULL,
  attribution_type TEXT CHECK (attribution_type IN ('PERSONAL','SHARED','UNKNOWN')),
  member_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  created_by TEXT NOT NULL REFERENCES users(id),
  CHECK((coalesce(attribution_type,'UNKNOWN')='PERSONAL')=(member_id IS NOT NULL)),
  FOREIGN KEY (ledger_id,account_id) REFERENCES accounts(ledger_id,id),
  FOREIGN KEY (ledger_id,target_account_id) REFERENCES accounts(ledger_id,id),
  FOREIGN KEY (ledger_id,member_id) REFERENCES ledger_members(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE recurring_rules (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  name TEXT NOT NULL,
  source_mapping_id TEXT,
  template_json TEXT NOT NULL CHECK (template_json IS NULL OR json_valid(template_json)),
  expected_amount_minor INTEGER CHECK(expected_amount_minor>=0),
  frequency TEXT NOT NULL,
  start_date TEXT NOT NULL CHECK (start_date IS NULL OR (date(start_date,'+0 days') IS NOT NULL AND date(start_date,'+0 days')=start_date)),
  end_date TEXT CHECK (end_date IS NULL OR (date(end_date,'+0 days') IS NOT NULL AND date(end_date,'+0 days')=end_date)),
  month_end_policy TEXT NOT NULL,
  next_run_date TEXT CHECK (next_run_date IS NULL OR (date(next_run_date,'+0 days') IS NOT NULL AND date(next_run_date,'+0 days')=next_run_date)),
  activation_cutoff TEXT CHECK (activation_cutoff IS NULL OR (date(activation_cutoff,'+0 days') IS NOT NULL AND date(activation_cutoff,'+0 days')=activation_cutoff)),
  status TEXT NOT NULL DEFAULT 'REVIEW' CHECK (status IN ('ACTIVE','PAUSED','ENDED','REVIEW')),
  CHECK(end_date IS NULL OR end_date>=start_date),
  CHECK(status<>'ACTIVE' OR (next_run_date IS NOT NULL AND (activation_cutoff IS NULL OR next_run_date>activation_cutoff))),
  FOREIGN KEY (ledger_id,source_mapping_id) REFERENCES migration_mappings(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE credit_cards (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  account_id TEXT,
  issuer TEXT,
  alias TEXT NOT NULL,
  last_four TEXT CHECK(last_four IS NULL OR (length(last_four)=4 AND last_four NOT GLOB '*[^0-9]*')),
  card_type TEXT NOT NULL CHECK (card_type IN ('CREDIT','DEBIT','HYBRID')),
  owner_member_id TEXT,
  default_user_member_id TEXT,
  payment_bank_account_id TEXT,
  billing_day INTEGER CHECK(billing_day BETWEEN 1 AND 31),
  payment_day INTEGER CHECK(payment_day BETWEEN 1 AND 31),
  statement_cycle TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','CLOSED','INACTIVE')),
  CHECK(card_type<>'CREDIT' OR account_id IS NOT NULL),
  CHECK(card_type<>'DEBIT' OR (account_id IS NULL AND payment_bank_account_id IS NOT NULL)),
  FOREIGN KEY (ledger_id,account_id) REFERENCES accounts(ledger_id,id),
  FOREIGN KEY (ledger_id,owner_member_id) REFERENCES ledger_members(ledger_id,id),
  FOREIGN KEY (ledger_id,default_user_member_id) REFERENCES ledger_members(ledger_id,id),
  FOREIGN KEY (ledger_id,payment_bank_account_id) REFERENCES bank_accounts(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE insurance_policies (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  account_id TEXT NOT NULL,
  policy_name TEXT NOT NULL,
  insurer TEXT,
  holder_member_id TEXT,
  start_date TEXT CHECK (start_date IS NULL OR (date(start_date,'+0 days') IS NOT NULL AND date(start_date,'+0 days')=start_date)),
  maturity_date TEXT CHECK (maturity_date IS NULL OR (date(maturity_date,'+0 days') IS NOT NULL AND date(maturity_date,'+0 days')=maturity_date)),
  monthly_premium_minor INTEGER CHECK(monthly_premium_minor>=0),
  legacy_paid_baseline_minor INTEGER CHECK(legacy_paid_baseline_minor>=0),
  baseline_date TEXT CHECK (baseline_date IS NULL OR (date(baseline_date,'+0 days') IS NOT NULL AND date(baseline_date,'+0 days')=baseline_date)),
  baseline_basis TEXT,
  recurring_rule_id TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','PAID_UP','MATURED','SURRENDERED','REVIEW')),
  UNIQUE(ledger_id,account_id),
  CHECK(legacy_paid_baseline_minor IS NULL OR (baseline_date IS NOT NULL AND baseline_basis IS NOT NULL)),
  FOREIGN KEY (ledger_id,account_id) REFERENCES accounts(ledger_id,id),
  FOREIGN KEY (ledger_id,holder_member_id) REFERENCES ledger_members(ledger_id,id),
  FOREIGN KEY (ledger_id,recurring_rule_id) REFERENCES recurring_rules(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE journal_source_links (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  journal_entry_id TEXT NOT NULL,
  source_transaction_id TEXT NOT NULL,
  link_type TEXT NOT NULL DEFAULT 'EVIDENCE' CHECK (link_type IN ('EVIDENCE','TRANSFER_SIDE','CARD_PAYMENT_SIDE')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(ledger_id,source_transaction_id),
  FOREIGN KEY (ledger_id,journal_entry_id) REFERENCES journal_entries(ledger_id,id),
  FOREIGN KEY (ledger_id,source_transaction_id) REFERENCES source_transactions(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE transaction_matches (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  source_a_id TEXT NOT NULL,
  source_b_id TEXT NOT NULL,
  match_type TEXT NOT NULL CHECK (match_type IN ('DUPLICATE','TRANSFER','CARD_PAYMENT','RELATED')),
  confidence_score INTEGER CHECK(confidence_score BETWEEN 0 AND 100),
  status TEXT NOT NULL DEFAULT 'CANDIDATE' CHECK (status IN ('CANDIDATE','CONFIRMED','REJECTED')),
  confirmed_by TEXT REFERENCES users(id),
  confirmed_at TEXT,
  evidence_json TEXT CHECK (evidence_json IS NULL OR json_valid(evidence_json)),
  CHECK(source_a_id<source_b_id),
  CHECK(status<>'CONFIRMED' OR (confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL)),
  UNIQUE(ledger_id,source_a_id,source_b_id,match_type),
  FOREIGN KEY (ledger_id,source_a_id) REFERENCES source_transactions(ledger_id,id),
  FOREIGN KEY (ledger_id,source_b_id) REFERENCES source_transactions(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE recurring_occurrences (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  rule_id TEXT NOT NULL,
  occurrence_key TEXT NOT NULL,
  expected_date TEXT NOT NULL CHECK (expected_date IS NULL OR (date(expected_date,'+0 days') IS NOT NULL AND date(expected_date,'+0 days')=expected_date)),
  expected_amount_minor INTEGER CHECK(expected_amount_minor>=0),
  actual_entry_id TEXT,
  state TEXT NOT NULL DEFAULT 'PLANNED' CHECK (state IN ('PLANNED','MATCHED','CONFIRMED','SKIPPED')),
  UNIQUE(ledger_id,rule_id,occurrence_key),
  UNIQUE(ledger_id,rule_id,expected_date),
  UNIQUE(ledger_id,actual_entry_id),
  CHECK(state NOT IN ('MATCHED','CONFIRMED') OR actual_entry_id IS NOT NULL),
  FOREIGN KEY (ledger_id,rule_id) REFERENCES recurring_rules(ledger_id,id),
  FOREIGN KEY (ledger_id,actual_entry_id) REFERENCES journal_entries(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE account_reconciliations (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  account_id TEXT NOT NULL,
  as_of_date TEXT NOT NULL CHECK (as_of_date IS NULL OR (date(as_of_date,'+0 days') IS NOT NULL AND date(as_of_date,'+0 days')=as_of_date)),
  source_balance_minor INTEGER,
  computed_balance_minor INTEGER NOT NULL,
  difference_minor INTEGER GENERATED ALWAYS AS (source_balance_minor-computed_balance_minor) STORED,
  balance_basis TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'REVIEW' CHECK (state IN ('REVIEW','MATCHED','APPROVED','ADJUSTED')),
  evidence_ref TEXT,
  adjustment_entry_id TEXT,
  approved_by TEXT REFERENCES users(id),
  CHECK(state NOT IN ('APPROVED','ADJUSTED') OR (approved_by IS NOT NULL AND source_balance_minor IS NOT NULL AND evidence_ref IS NOT NULL)),
  CHECK(state<>'MATCHED' OR (source_balance_minor IS NOT NULL AND source_balance_minor=computed_balance_minor)),
  CHECK(state<>'ADJUSTED' OR adjustment_entry_id IS NOT NULL),
  FOREIGN KEY (ledger_id,account_id) REFERENCES accounts(ledger_id,id),
  FOREIGN KEY (ledger_id,adjustment_entry_id) REFERENCES journal_entries(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE change_requests (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  journal_entry_id TEXT NOT NULL,
  requested_by TEXT NOT NULL REFERENCES users(id),
  request_kind TEXT NOT NULL CHECK (request_kind IN ('UPDATE','CANCEL')),
  proposed_json TEXT NOT NULL CHECK (proposed_json IS NULL OR json_valid(proposed_json)),
  reason TEXT NOT NULL CHECK(length(trim(reason))>0),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  decided_by TEXT REFERENCES users(id),
  decided_at TEXT,
  correction_entry_id TEXT,
  CHECK(status='PENDING' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK(status<>'APPROVED' OR correction_entry_id IS NOT NULL),
  FOREIGN KEY (ledger_id,journal_entry_id) REFERENCES journal_entries(ledger_id,id),
  FOREIGN KEY (ledger_id,correction_entry_id) REFERENCES journal_entries(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE installment_schedules (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  card_id TEXT NOT NULL,
  purchase_entry_id TEXT NOT NULL,
  installment_no INTEGER NOT NULL CHECK(installment_no>=1),
  installment_total INTEGER NOT NULL CHECK(installment_total>=1),
  due_date TEXT CHECK (due_date IS NULL OR (date(due_date,'+0 days') IS NOT NULL AND date(due_date,'+0 days')=due_date)),
  principal_minor INTEGER NOT NULL CHECK(principal_minor>=0),
  fee_minor INTEGER CHECK(fee_minor>=0),
  payment_entry_id TEXT,
  status TEXT NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED','PAID','CANCELLED')),
  UNIQUE(ledger_id,purchase_entry_id,installment_no),
  CHECK(installment_no<=installment_total),
  CHECK(status<>'PAID' OR payment_entry_id IS NOT NULL),
  FOREIGN KEY (ledger_id,card_id) REFERENCES credit_cards(ledger_id,id),
  FOREIGN KEY (ledger_id,purchase_entry_id) REFERENCES journal_entries(ledger_id,id),
  FOREIGN KEY (ledger_id,payment_entry_id) REFERENCES journal_entries(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE insurance_valuations (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  policy_id TEXT NOT NULL,
  as_of_date TEXT NOT NULL CHECK (as_of_date IS NULL OR (date(as_of_date,'+0 days') IS NOT NULL AND date(as_of_date,'+0 days')=as_of_date)),
  value_minor INTEGER NOT NULL CHECK(value_minor>=0),
  valuation_basis TEXT NOT NULL,
  evidence_ref TEXT,
  recorded_by TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','CONFIRMED','REJECTED')),
  supersedes_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(ledger_id,supersedes_id),
  CHECK(supersedes_id IS NULL OR supersedes_id<>id),
  FOREIGN KEY (ledger_id,policy_id) REFERENCES insurance_policies(ledger_id,id),
  FOREIGN KEY (ledger_id,supersedes_id) REFERENCES insurance_valuations(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE journal_lines (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  entry_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  line_no INTEGER NOT NULL CHECK(line_no>=1),
  debit_minor INTEGER NOT NULL DEFAULT 0,
  credit_minor INTEGER NOT NULL DEFAULT 0,
  original_currency TEXT,
  original_amount_minor INTEGER,
  fx_rate_text TEXT,
  fx_source TEXT,
  fx_as_of TEXT,
  insurance_policy_id TEXT,
  premium_delta_minor INTEGER,
  memo TEXT,
  UNIQUE(ledger_id,entry_id,line_no),
  CHECK((insurance_policy_id IS NULL)=(premium_delta_minor IS NULL)),
  CHECK(premium_delta_minor IS NULL OR premium_delta_minor<>0),
  CHECK((debit_minor>0 AND credit_minor=0) OR (credit_minor>0 AND debit_minor=0)),
  CHECK(original_currency IS NULL OR original_currency='KRW' OR (original_amount_minor IS NOT NULL AND fx_rate_text IS NOT NULL AND fx_source IS NOT NULL AND fx_as_of IS NOT NULL)),
  FOREIGN KEY (ledger_id,entry_id) REFERENCES journal_entries(ledger_id,id),
  FOREIGN KEY (ledger_id,account_id) REFERENCES accounts(ledger_id,id),
  FOREIGN KEY (ledger_id,insurance_policy_id) REFERENCES insurance_policies(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

CREATE TABLE expense_allocations (
  id TEXT PRIMARY KEY NOT NULL,
  ledger_id TEXT NOT NULL REFERENCES ledgers(id),
  journal_line_id TEXT NOT NULL,
  attribution_type TEXT NOT NULL CHECK (attribution_type IN ('PERSONAL','SHARED','UNKNOWN')),
  member_id TEXT,
  amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
  CHECK((attribution_type='PERSONAL' AND member_id IS NOT NULL) OR (attribution_type<>'PERSONAL' AND member_id IS NULL)),
  FOREIGN KEY (ledger_id,journal_line_id) REFERENCES journal_lines(ledger_id,id),
  FOREIGN KEY (ledger_id,member_id) REFERENCES ledger_members(ledger_id,id),
  UNIQUE (ledger_id,id)
) STRICT;

-- Indexes: exact identity constraints vs non-unique matching candidates.
CREATE UNIQUE INDEX ux_source_onblur_id ON source_transactions(ledger_id,source_book_key,source_type_code,source_record_id) WHERE source_type='ONBLUR' AND source_record_id IS NOT NULL AND source_record_id<>'';
CREATE UNIQUE INDEX ux_source_provider_id ON source_transactions(ledger_id,source_type,source_account_key,source_type_code,source_record_id) WHERE source_type<>'ONBLUR' AND source_account_key IS NOT NULL AND source_type_code IS NOT NULL AND source_record_id IS NOT NULL AND source_record_id<>'';
CREATE UNIQUE INDEX ux_source_file_row ON source_transactions(ledger_id,source_type,source_file_sha256,source_row_number) WHERE source_file_sha256 IS NOT NULL;
CREATE UNIQUE INDEX ux_source_batch_export ON source_transactions(ledger_id,import_batch_id,export_row_key) WHERE import_batch_id IS NOT NULL AND export_row_key IS NOT NULL;
CREATE INDEX ix_source_fingerprint ON source_transactions(ledger_id,fingerprint);
CREATE INDEX ix_members_user ON ledger_members(user_id,status,ledger_id);
CREATE INDEX ix_entries_date ON journal_entries(ledger_id,status,transaction_date);
CREATE INDEX ix_lines_account ON journal_lines(ledger_id,account_id,entry_id);
CREATE UNIQUE INDEX ux_premium_event ON journal_lines(ledger_id,entry_id,insurance_policy_id) WHERE insurance_policy_id IS NOT NULL;
CREATE INDEX ix_alloc_line ON expense_allocations(ledger_id,journal_line_id);
CREATE INDEX ix_accounts_parent ON accounts(ledger_id,parent_id);
CREATE INDEX ix_matches_a ON transaction_matches(ledger_id,source_a_id,status,match_type);
CREATE INDEX ix_matches_b ON transaction_matches(ledger_id,source_b_id,status,match_type);
CREATE INDEX ix_links_entry ON journal_source_links(ledger_id,journal_entry_id);
CREATE UNIQUE INDEX ux_posted_reversal ON journal_entries(ledger_id,reversed_entry_id) WHERE status='POSTED' AND reversed_entry_id IS NOT NULL;
CREATE UNIQUE INDEX ux_valuation_root_date ON insurance_valuations(ledger_id,policy_id,as_of_date) WHERE status='CONFIRMED' AND supersedes_id IS NULL;
CREATE INDEX ix_valuation_date ON insurance_valuations(ledger_id,policy_id,as_of_date,status);
CREATE INDEX ix_occurrence_date ON recurring_occurrences(ledger_id,expected_date,state);
CREATE INDEX ix_audit_date ON audit_logs(ledger_id,event_at);
CREATE UNIQUE INDEX ux_change_pending ON change_requests(ledger_id,journal_entry_id,requested_by) WHERE status='PENDING';
CREATE UNIQUE INDEX ux_change_approved ON change_requests(ledger_id,journal_entry_id) WHERE status='APPROVED';

CREATE TRIGGER ledger_members_scope_fixed BEFORE UPDATE ON ledger_members
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER invitations_scope_fixed BEFORE UPDATE ON invitations
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER accounts_scope_fixed BEFORE UPDATE ON accounts
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER bank_accounts_scope_fixed BEFORE UPDATE ON bank_accounts
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER credit_cards_scope_fixed BEFORE UPDATE ON credit_cards
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER loans_scope_fixed BEFORE UPDATE ON loans
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER installment_schedules_scope_fixed BEFORE UPDATE ON installment_schedules
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER insurance_policies_scope_fixed BEFORE UPDATE ON insurance_policies
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER insurance_valuations_scope_fixed BEFORE UPDATE ON insurance_valuations
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER journal_entries_scope_fixed BEFORE UPDATE ON journal_entries
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER journal_lines_scope_fixed BEFORE UPDATE ON journal_lines
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER expense_allocations_scope_fixed BEFORE UPDATE ON expense_allocations
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER journal_source_links_scope_fixed BEFORE UPDATE ON journal_source_links
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER import_batches_scope_fixed BEFORE UPDATE ON import_batches
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER import_profiles_scope_fixed BEFORE UPDATE ON import_profiles
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER source_transactions_scope_fixed BEFORE UPDATE ON source_transactions
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER transaction_matches_scope_fixed BEFORE UPDATE ON transaction_matches
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER classification_rules_scope_fixed BEFORE UPDATE ON classification_rules
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER recurring_rules_scope_fixed BEFORE UPDATE ON recurring_rules
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER recurring_occurrences_scope_fixed BEFORE UPDATE ON recurring_occurrences
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER account_reconciliations_scope_fixed BEFORE UPDATE ON account_reconciliations
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER audit_logs_scope_fixed BEFORE UPDATE ON audit_logs
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER period_closings_scope_fixed BEFORE UPDATE ON period_closings
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER backup_records_scope_fixed BEFORE UPDATE ON backup_records
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER migration_mappings_scope_fixed BEFORE UPDATE ON migration_mappings
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER change_requests_scope_fixed BEFORE UPDATE ON change_requests
WHEN NEW.id<>OLD.id OR NEW.ledger_id<>OLD.ledger_id
BEGIN
SELECT RAISE(ABORT,'identity and ledger immutable') WHERE 1;
END;

CREATE TRIGGER ledger_creator_active BEFORE INSERT ON ledgers
BEGIN
SELECT RAISE(ABORT,'active creator required') WHERE NOT EXISTS(SELECT 1 FROM users WHERE id=NEW.created_by AND status='ACTIVE');
END;

CREATE TRIGGER ledger_bootstrap_admin AFTER INSERT ON ledgers
BEGIN
INSERT INTO ledger_members(id,ledger_id,user_id,role,status,approved_by,approved_at) VALUES('bootstrap:'||NEW.id,NEW.id,NEW.created_by,'ADMIN','ACTIVE',NEW.created_by,(strftime('%Y-%m-%dT%H:%M:%fZ','now')));
END;

CREATE TRIGGER member_insert_guard BEFORE INSERT ON ledger_members
BEGIN
SELECT RAISE(ABORT,'invalid initial membership') WHERE NEW.status NOT IN ('ACTIVE','PENDING');
  SELECT RAISE(ABORT,'disabled member') WHERE NOT EXISTS(SELECT 1 FROM users WHERE id=NEW.user_id AND status='ACTIVE');
  SELECT RAISE(ABORT,'membership must start pending') WHERE NEW.status='ACTIVE' AND NOT (NEW.role='ADMIN' AND NEW.user_id=NEW.approved_by AND EXISTS(SELECT 1 FROM ledgers WHERE id=NEW.ledger_id AND created_by=NEW.user_id) AND NOT EXISTS(SELECT 1 FROM ledger_members WHERE ledger_id=NEW.ledger_id));
  SELECT RAISE(ABORT,'consumed invite required') WHERE NEW.status='PENDING' AND (NEW.role<>'MEMBER' OR NOT EXISTS(SELECT 1 FROM invitations WHERE ledger_id=NEW.ledger_id AND consumed_by=NEW.user_id AND consumed_at IS NOT NULL));
END;

CREATE TRIGGER member_update_guard BEFORE UPDATE ON ledger_members
BEGIN
SELECT RAISE(ABORT,'member user immutable') WHERE NEW.user_id<>OLD.user_id;
  SELECT RAISE(ABORT,'last active administrator') WHERE OLD.status='ACTIVE' AND OLD.role='ADMIN' AND NOT EXISTS(SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id WHERE m.ledger_id=OLD.ledger_id AND m.id<>OLD.id AND m.role='ADMIN' AND m.status='ACTIVE' AND u.status='ACTIVE') AND (NEW.role<>'ADMIN' OR NEW.status<>'ACTIVE');
  SELECT RAISE(ABORT,'admin approval required') WHERE (NEW.status<>OLD.status OR NEW.role<>OLD.role) AND (NEW.approved_at IS NULL OR NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.approved_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN'));
  SELECT RAISE(ABORT,'disabled member') WHERE NEW.status='ACTIVE' AND NOT EXISTS(SELECT 1 FROM users WHERE id=NEW.user_id AND status='ACTIVE');
END;

CREATE TRIGGER member_no_delete BEFORE DELETE ON ledger_members
BEGIN
SELECT RAISE(ABORT,'retain membership history') WHERE 1;
END;

CREATE TRIGGER user_disable_last_admin BEFORE UPDATE OF status ON users
WHEN OLD.status='ACTIVE' AND NEW.status='DISABLED'
BEGIN
SELECT RAISE(ABORT,'cannot disable last admin') WHERE EXISTS(SELECT 1 FROM ledger_members m WHERE m.user_id=OLD.id AND m.status='ACTIVE' AND m.role='ADMIN' AND NOT EXISTS(SELECT 1 FROM ledger_members n JOIN users u ON u.id=n.user_id WHERE n.ledger_id=m.ledger_id AND n.user_id<>OLD.id AND n.status='ACTIVE' AND n.role='ADMIN' AND u.status='ACTIVE'));
END;

CREATE TRIGGER invitation_insert BEFORE INSERT ON invitations
BEGIN
SELECT RAISE(ABORT,'active admin required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.created_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
  SELECT RAISE(ABORT,'invalid new invitation') WHERE NEW.consumed_at IS NOT NULL OR NEW.revoked_at IS NOT NULL OR julianday(NEW.expires_at)<=julianday('now') OR julianday(NEW.created_at)>julianday('now');
  SELECT RAISE(ABORT,'not shareable ledger') WHERE EXISTS(SELECT 1 FROM ledgers WHERE id=NEW.ledger_id AND (kind='PERSONAL' OR status<>'ACTIVE'));
END;

CREATE TRIGGER invitation_update BEFORE UPDATE ON invitations
BEGIN
SELECT RAISE(ABORT,'invite identity immutable') WHERE NEW.token_hash<>OLD.token_hash OR NEW.created_by<>OLD.created_by OR NEW.created_at<>OLD.created_at OR NEW.expires_at<>OLD.expires_at OR NEW.invited_email IS NOT OLD.invited_email;
  SELECT RAISE(ABORT,'invitation already consumed or revoked') WHERE OLD.consumed_at IS NOT NULL OR OLD.revoked_at IS NOT NULL;
  SELECT RAISE(ABORT,'invalid invite consumption') WHERE NEW.consumed_at IS NOT NULL AND (NEW.revoked_at IS NOT NULL OR julianday(NEW.consumed_at) IS NULL OR julianday('now')>=julianday(OLD.expires_at) OR abs(julianday(NEW.consumed_at)-julianday('now'))>0.0007 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.consumed_by AND u.status='ACTIVE') OR EXISTS(SELECT 1 FROM ledger_members WHERE ledger_id=NEW.ledger_id AND user_id=NEW.consumed_by));
END;

CREATE TRIGGER invitation_consume AFTER UPDATE ON invitations
WHEN OLD.consumed_at IS NULL AND NEW.consumed_at IS NOT NULL
BEGIN
INSERT INTO ledger_members(id,ledger_id,user_id,role,status) VALUES('invite:'||NEW.id,NEW.ledger_id,NEW.consumed_by,'MEMBER','PENDING');
END;

CREATE TRIGGER invitation_no_delete BEFORE DELETE ON invitations
BEGIN
SELECT RAISE(ABORT,'retain invitation history') WHERE 1;
END;

CREATE TRIGGER account_tree_insert BEFORE INSERT ON accounts
BEGIN
SELECT RAISE(ABORT,'parent must be same-type group') WHERE NEW.parent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM accounts p WHERE p.ledger_id=NEW.ledger_id AND p.id=NEW.parent_id AND p.type=NEW.type AND p.is_postable=0);
  SELECT RAISE(ABORT,'account hierarchy cycle') WHERE NEW.parent_id IS NOT NULL AND EXISTS(WITH RECURSIVE chain(id) AS (SELECT NEW.parent_id UNION SELECT a.parent_id FROM accounts a JOIN chain c ON a.id=c.id AND a.ledger_id=NEW.ledger_id WHERE a.parent_id IS NOT NULL) SELECT 1 FROM chain WHERE id=NEW.id);
END;

CREATE TRIGGER account_tree_update BEFORE UPDATE ON accounts
BEGIN
SELECT RAISE(ABORT,'parent must be same-type group') WHERE NEW.parent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM accounts p WHERE p.ledger_id=NEW.ledger_id AND p.id=NEW.parent_id AND p.type=NEW.type AND p.is_postable=0);
  SELECT RAISE(ABORT,'account hierarchy cycle') WHERE NEW.parent_id IS NOT NULL AND EXISTS(WITH RECURSIVE chain(id) AS (SELECT NEW.parent_id UNION SELECT a.parent_id FROM accounts a JOIN chain c ON a.id=c.id AND a.ledger_id=NEW.ledger_id WHERE a.parent_id IS NOT NULL) SELECT 1 FROM chain WHERE id=NEW.id);
  SELECT RAISE(ABORT,'referenced account type/postability immutable') WHERE (NEW.type<>OLD.type OR NEW.is_postable<>OLD.is_postable) AND (EXISTS(SELECT 1 FROM journal_lines WHERE ledger_id=OLD.ledger_id AND account_id=OLD.id) OR EXISTS(SELECT 1 FROM accounts WHERE ledger_id=OLD.ledger_id AND parent_id=OLD.id) OR EXISTS(SELECT 1 FROM bank_accounts WHERE ledger_id=OLD.ledger_id AND account_id=OLD.id) OR EXISTS(SELECT 1 FROM credit_cards WHERE ledger_id=OLD.ledger_id AND account_id=OLD.id) OR EXISTS(SELECT 1 FROM loans WHERE ledger_id=OLD.ledger_id AND account_id=OLD.id) OR EXISTS(SELECT 1 FROM insurance_policies WHERE ledger_id=OLD.ledger_id AND account_id=OLD.id));
  SELECT RAISE(ABORT,'account dates invalidate history') WHERE (NEW.opened_on IS NOT OLD.opened_on OR NEW.closed_on IS NOT OLD.closed_on) AND EXISTS(SELECT 1 FROM journal_lines l JOIN journal_entries e ON e.ledger_id=l.ledger_id AND e.id=l.entry_id WHERE l.ledger_id=OLD.ledger_id AND l.account_id=OLD.id AND e.status='POSTED' AND ((NEW.opened_on IS NOT NULL AND e.transaction_date<NEW.opened_on) OR (NEW.closed_on IS NOT NULL AND e.transaction_date>NEW.closed_on)));
END;

CREATE TRIGGER bank_accounts_account_insert BEFORE INSERT ON bank_accounts
BEGIN
SELECT RAISE(ABORT,'invalid financial account type') WHERE NEW.account_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM accounts WHERE ledger_id=NEW.ledger_id AND id=NEW.account_id AND type='ASSET' AND is_postable=1);
END;

CREATE TRIGGER bank_accounts_account_update BEFORE UPDATE ON bank_accounts
BEGIN
SELECT RAISE(ABORT,'invalid financial account type') WHERE NEW.account_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM accounts WHERE ledger_id=NEW.ledger_id AND id=NEW.account_id AND type='ASSET' AND is_postable=1);
END;

CREATE TRIGGER credit_cards_account_insert BEFORE INSERT ON credit_cards
BEGIN
SELECT RAISE(ABORT,'invalid financial account type') WHERE NEW.account_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM accounts WHERE ledger_id=NEW.ledger_id AND id=NEW.account_id AND type='LIABILITY' AND is_postable=1);
END;

CREATE TRIGGER credit_cards_account_update BEFORE UPDATE ON credit_cards
BEGIN
SELECT RAISE(ABORT,'invalid financial account type') WHERE NEW.account_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM accounts WHERE ledger_id=NEW.ledger_id AND id=NEW.account_id AND type='LIABILITY' AND is_postable=1);
END;

CREATE TRIGGER loans_account_insert BEFORE INSERT ON loans
BEGIN
SELECT RAISE(ABORT,'invalid financial account type') WHERE NEW.account_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM accounts WHERE ledger_id=NEW.ledger_id AND id=NEW.account_id AND type='LIABILITY' AND is_postable=1);
END;

CREATE TRIGGER loans_account_update BEFORE UPDATE ON loans
BEGIN
SELECT RAISE(ABORT,'invalid financial account type') WHERE NEW.account_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM accounts WHERE ledger_id=NEW.ledger_id AND id=NEW.account_id AND type='LIABILITY' AND is_postable=1);
END;

CREATE TRIGGER insurance_policies_account_insert BEFORE INSERT ON insurance_policies
BEGIN
SELECT RAISE(ABORT,'invalid financial account type') WHERE NEW.account_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM accounts WHERE ledger_id=NEW.ledger_id AND id=NEW.account_id AND type='ASSET' AND is_postable=1);
END;

CREATE TRIGGER insurance_policies_account_update BEFORE UPDATE ON insurance_policies
BEGIN
SELECT RAISE(ABORT,'invalid financial account type') WHERE NEW.account_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM accounts WHERE ledger_id=NEW.ledger_id AND id=NEW.account_id AND type='ASSET' AND is_postable=1);
END;

CREATE TRIGGER entry_insert_guard BEFORE INSERT ON journal_entries
BEGIN
SELECT RAISE(ABORT,'active member required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.created_by AND m.status='ACTIVE' AND u.status='ACTIVE');
  SELECT RAISE(ABORT,'insert draft first') WHERE NEW.status='POSTED';
  SELECT RAISE(ABORT,'closed period') WHERE EXISTS(SELECT 1 FROM period_closings WHERE ledger_id=NEW.ledger_id AND NEW.transaction_date BETWEEN period_start AND period_end);
  SELECT RAISE(ABORT,'admin required for special entry') WHERE NEW.entry_kind<>'NORMAL' AND NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.created_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
END;

CREATE TRIGGER entry_draft_guard BEFORE UPDATE ON journal_entries
BEGIN
SELECT RAISE(ABORT,'creator immutable') WHERE NEW.created_by<>OLD.created_by;
  SELECT RAISE(ABORT,'closed period') WHERE EXISTS(SELECT 1 FROM period_closings WHERE ledger_id=OLD.ledger_id AND OLD.transaction_date BETWEEN period_start AND period_end) OR EXISTS(SELECT 1 FROM period_closings WHERE ledger_id=NEW.ledger_id AND NEW.transaction_date BETWEEN period_start AND period_end);
END;

CREATE TRIGGER entry_delete_guard BEFORE DELETE ON journal_entries
BEGIN
SELECT RAISE(ABORT,'closed period') WHERE EXISTS(SELECT 1 FROM period_closings WHERE ledger_id=OLD.ledger_id AND OLD.transaction_date BETWEEN period_start AND period_end);
END;

CREATE TRIGGER journal_entries_no_update BEFORE UPDATE ON journal_entries
WHEN OLD.status='POSTED'
BEGIN
SELECT RAISE(ABORT,'journal_entries immutable') WHERE 1;
END;

CREATE TRIGGER journal_entries_no_delete BEFORE DELETE ON journal_entries
WHEN OLD.status='POSTED'
BEGIN
SELECT RAISE(ABORT,'journal_entries immutable') WHERE 1;
END;

CREATE TRIGGER journal_lines_guard_insert BEFORE INSERT ON journal_lines
BEGIN
SELECT RAISE(ABORT,'posted or closed entry immutable') WHERE EXISTS(SELECT 1 FROM journal_entries e WHERE e.ledger_id=NEW.ledger_id AND e.id=NEW.entry_id AND (e.status='POSTED' OR EXISTS(SELECT 1 FROM period_closings WHERE ledger_id=e.ledger_id AND e.transaction_date BETWEEN period_start AND period_end)));
END;

CREATE TRIGGER journal_lines_guard_update BEFORE UPDATE ON journal_lines
BEGIN
SELECT RAISE(ABORT,'posted or closed entry immutable') WHERE EXISTS(SELECT 1 FROM journal_entries e WHERE e.ledger_id=OLD.ledger_id AND e.id=OLD.entry_id AND (e.status='POSTED' OR EXISTS(SELECT 1 FROM period_closings WHERE ledger_id=e.ledger_id AND e.transaction_date BETWEEN period_start AND period_end))) OR EXISTS(SELECT 1 FROM journal_entries e WHERE e.ledger_id=NEW.ledger_id AND e.id=NEW.entry_id AND (e.status='POSTED' OR EXISTS(SELECT 1 FROM period_closings WHERE ledger_id=e.ledger_id AND e.transaction_date BETWEEN period_start AND period_end)));
END;

CREATE TRIGGER journal_lines_guard_delete BEFORE DELETE ON journal_lines
BEGIN
SELECT RAISE(ABORT,'posted or closed entry immutable') WHERE EXISTS(SELECT 1 FROM journal_entries e WHERE e.ledger_id=OLD.ledger_id AND e.id=OLD.entry_id AND (e.status='POSTED' OR EXISTS(SELECT 1 FROM period_closings WHERE ledger_id=e.ledger_id AND e.transaction_date BETWEEN period_start AND period_end)));
END;

CREATE TRIGGER expense_allocations_guard_insert BEFORE INSERT ON expense_allocations
BEGIN
SELECT RAISE(ABORT,'posted or closed entry immutable') WHERE EXISTS(SELECT 1 FROM journal_lines l WHERE l.ledger_id=NEW.ledger_id AND l.id=NEW.journal_line_id AND EXISTS(SELECT 1 FROM journal_entries e WHERE e.ledger_id=l.ledger_id AND e.id=l.entry_id AND (e.status='POSTED' OR EXISTS(SELECT 1 FROM period_closings WHERE ledger_id=e.ledger_id AND e.transaction_date BETWEEN period_start AND period_end))));
  SELECT RAISE(ABORT,'allocation requires expense line') WHERE NOT EXISTS(SELECT 1 FROM journal_lines l JOIN accounts a ON a.ledger_id=l.ledger_id AND a.id=l.account_id WHERE l.ledger_id=NEW.ledger_id AND l.id=NEW.journal_line_id AND a.type='EXPENSE');
END;

CREATE TRIGGER expense_allocations_guard_update BEFORE UPDATE ON expense_allocations
BEGIN
SELECT RAISE(ABORT,'posted or closed entry immutable') WHERE EXISTS(SELECT 1 FROM journal_lines l WHERE l.ledger_id=OLD.ledger_id AND l.id=OLD.journal_line_id AND EXISTS(SELECT 1 FROM journal_entries e WHERE e.ledger_id=l.ledger_id AND e.id=l.entry_id AND (e.status='POSTED' OR EXISTS(SELECT 1 FROM period_closings WHERE ledger_id=e.ledger_id AND e.transaction_date BETWEEN period_start AND period_end)))) OR EXISTS(SELECT 1 FROM journal_lines l WHERE l.ledger_id=NEW.ledger_id AND l.id=NEW.journal_line_id AND EXISTS(SELECT 1 FROM journal_entries e WHERE e.ledger_id=l.ledger_id AND e.id=l.entry_id AND (e.status='POSTED' OR EXISTS(SELECT 1 FROM period_closings WHERE ledger_id=e.ledger_id AND e.transaction_date BETWEEN period_start AND period_end))));
  SELECT RAISE(ABORT,'allocation requires expense line') WHERE NOT EXISTS(SELECT 1 FROM journal_lines l JOIN accounts a ON a.ledger_id=l.ledger_id AND a.id=l.account_id WHERE l.ledger_id=NEW.ledger_id AND l.id=NEW.journal_line_id AND a.type='EXPENSE');
END;

CREATE TRIGGER expense_allocations_guard_delete BEFORE DELETE ON expense_allocations
BEGIN
SELECT RAISE(ABORT,'posted or closed entry immutable') WHERE EXISTS(SELECT 1 FROM journal_lines l WHERE l.ledger_id=OLD.ledger_id AND l.id=OLD.journal_line_id AND EXISTS(SELECT 1 FROM journal_entries e WHERE e.ledger_id=l.ledger_id AND e.id=l.entry_id AND (e.status='POSTED' OR EXISTS(SELECT 1 FROM period_closings WHERE ledger_id=e.ledger_id AND e.transaction_date BETWEEN period_start AND period_end))));
END;

CREATE TRIGGER entry_post_validate BEFORE UPDATE OF status ON journal_entries
WHEN NEW.status='POSTED' AND OLD.status<>'POSTED'
BEGIN
SELECT RAISE(ABORT,'active member required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.posted_by AND m.status='ACTIVE' AND u.status='ACTIVE');
  SELECT RAISE(ABORT,'special posting requires admin') WHERE NEW.entry_kind<>'NORMAL' AND NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.posted_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
  SELECT RAISE(ABORT,'creator no longer active') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.created_by AND m.status='ACTIVE' AND u.status='ACTIVE');
  SELECT RAISE(ABORT,'only own new entry or admin') WHERE NEW.posted_by<>NEW.created_by AND NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.posted_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
  SELECT RAISE(ABORT,'future transaction') WHERE NEW.transaction_date>date('now','+9 hours');
  SELECT RAISE(ABORT,'minimum two lines') WHERE (SELECT count(*) FROM journal_lines WHERE ledger_id=NEW.ledger_id AND entry_id=NEW.id)<2;
  SELECT RAISE(ABORT,'unbalanced entry') WHERE (SELECT coalesce(sum(debit_minor-credit_minor),0) FROM journal_lines WHERE ledger_id=NEW.ledger_id AND entry_id=NEW.id)<>0;
  SELECT RAISE(ABORT,'account not postable on transaction date') WHERE EXISTS(SELECT 1 FROM journal_lines l JOIN accounts a ON a.ledger_id=l.ledger_id AND a.id=l.account_id WHERE l.ledger_id=NEW.ledger_id AND l.entry_id=NEW.id AND (a.is_postable=0 OR (a.opened_on IS NOT NULL AND NEW.transaction_date<a.opened_on) OR (a.closed_on IS NOT NULL AND NEW.transaction_date>a.closed_on) OR (a.status<>'ACTIVE' AND (NEW.origin<>'IMPORT' OR a.closed_on IS NULL OR NEW.transaction_date>a.closed_on))));
  SELECT RAISE(ABORT,'expense allocation mismatch') WHERE EXISTS(SELECT 1 FROM journal_lines l JOIN accounts a ON a.ledger_id=l.ledger_id AND a.id=l.account_id WHERE l.ledger_id=NEW.ledger_id AND l.entry_id=NEW.id AND ((a.type='EXPENSE' AND l.debit_minor+l.credit_minor<>(SELECT coalesce(sum(x.amount_minor),0) FROM expense_allocations x WHERE x.ledger_id=l.ledger_id AND x.journal_line_id=l.id)) OR (a.type<>'EXPENSE' AND EXISTS(SELECT 1 FROM expense_allocations x WHERE x.ledger_id=l.ledger_id AND x.journal_line_id=l.id))));
  SELECT RAISE(ABORT,'import entry requires source') WHERE NEW.origin='IMPORT' AND NOT EXISTS(SELECT 1 FROM journal_source_links WHERE ledger_id=NEW.ledger_id AND journal_entry_id=NEW.id);
  SELECT RAISE(ABORT,'invalid reversal target') WHERE NEW.entry_kind='REVERSAL' AND NOT EXISTS(SELECT 1 FROM journal_entries e WHERE e.ledger_id=NEW.ledger_id AND e.id=NEW.reversed_entry_id AND e.status='POSTED' AND e.entry_kind<>'REVERSAL' AND NEW.transaction_date>=e.transaction_date);
  SELECT RAISE(ABORT,'reversal must exactly invert accounts') WHERE NEW.entry_kind='REVERSAL' AND EXISTS(SELECT account_id FROM journal_lines WHERE ledger_id=NEW.ledger_id AND entry_id IN (NEW.id,NEW.reversed_entry_id) GROUP BY account_id HAVING sum(CASE WHEN entry_id=NEW.id THEN debit_minor ELSE -credit_minor END)<>0 OR sum(CASE WHEN entry_id=NEW.id THEN credit_minor ELSE -debit_minor END)<>0);
  SELECT RAISE(ABORT,'reversal attribution mismatch') WHERE NEW.entry_kind='REVERSAL' AND EXISTS(SELECT l.account_id,x.attribution_type,x.member_id FROM journal_lines l JOIN expense_allocations x ON x.ledger_id=l.ledger_id AND x.journal_line_id=l.id WHERE l.ledger_id=NEW.ledger_id AND l.entry_id IN (NEW.id,NEW.reversed_entry_id) GROUP BY l.account_id,x.attribution_type,x.member_id HAVING sum(CASE WHEN l.debit_minor>0 THEN x.amount_minor ELSE -x.amount_minor END)<>0);
  SELECT RAISE(ABORT,'reversal premium delta mismatch') WHERE NEW.entry_kind='REVERSAL' AND EXISTS(SELECT insurance_policy_id FROM journal_lines WHERE ledger_id=NEW.ledger_id AND entry_id IN (NEW.id,NEW.reversed_entry_id) AND insurance_policy_id IS NOT NULL GROUP BY insurance_policy_id HAVING sum(premium_delta_minor)<>0);
  SELECT RAISE(ABORT,'unresolved or future source') WHERE EXISTS(SELECT 1 FROM journal_source_links k JOIN source_transactions s ON s.ledger_id=k.ledger_id AND s.id=k.source_transaction_id WHERE k.ledger_id=NEW.ledger_id AND k.journal_entry_id=NEW.id AND (s.payment_mode='UNKNOWN' OR s.transaction_date>date('now','+9 hours')));
END;

CREATE TRIGGER period_close_guard BEFORE INSERT ON period_closings
BEGIN
SELECT RAISE(ABORT,'active admin required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.closed_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
  SELECT RAISE(ABORT,'overlapping closed period') WHERE EXISTS(SELECT 1 FROM period_closings WHERE ledger_id=NEW.ledger_id AND NEW.period_start<=period_end AND NEW.period_end>=period_start);
  SELECT RAISE(ABORT,'unposted entries in period') WHERE EXISTS(SELECT 1 FROM journal_entries WHERE ledger_id=NEW.ledger_id AND transaction_date BETWEEN NEW.period_start AND NEW.period_end AND status<>'POSTED');
  SELECT RAISE(ABORT,'period not ended') WHERE NEW.period_end>=date('now','+9 hours');
END;

CREATE TRIGGER period_closings_no_update BEFORE UPDATE ON period_closings
WHEN 1
BEGIN
SELECT RAISE(ABORT,'period_closings immutable') WHERE 1;
END;

CREATE TRIGGER period_closings_no_delete BEFORE DELETE ON period_closings
WHEN 1
BEGIN
SELECT RAISE(ABORT,'period_closings immutable') WHERE 1;
END;

CREATE TRIGGER audit_logs_no_update BEFORE UPDATE ON audit_logs
WHEN 1
BEGIN
SELECT RAISE(ABORT,'audit_logs immutable') WHERE 1;
END;

CREATE TRIGGER audit_logs_no_delete BEFORE DELETE ON audit_logs
WHEN 1
BEGIN
SELECT RAISE(ABORT,'audit_logs immutable') WHERE 1;
END;

CREATE TRIGGER source_insert_guard BEFORE INSERT ON source_transactions
BEGIN
SELECT RAISE(ABORT,'inactive submitter') WHERE NEW.submitted_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.submitted_by AND m.status='ACTIVE' AND u.status='ACTIVE');
  SELECT RAISE(ABORT,'source batch mismatch') WHERE NEW.import_batch_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM import_batches b WHERE b.ledger_id=NEW.ledger_id AND b.id=NEW.import_batch_id AND b.source_type=NEW.source_type AND (NEW.source_file_sha256 IS NULL OR b.file_sha256=NEW.source_file_sha256));
END;

CREATE TRIGGER source_raw_immutable BEFORE UPDATE ON source_transactions
BEGIN
SELECT RAISE(ABORT,'raw source immutable') WHERE NEW.import_batch_id IS NOT OLD.import_batch_id OR NEW.source_type IS NOT OLD.source_type OR NEW.record_kind IS NOT OLD.record_kind OR NEW.source_book_key IS NOT OLD.source_book_key OR NEW.source_type_code IS NOT OLD.source_type_code OR NEW.source_record_id IS NOT OLD.source_record_id OR NEW.export_row_key IS NOT OLD.export_row_key OR NEW.source_file_sha256 IS NOT OLD.source_file_sha256 OR NEW.source_row_number IS NOT OLD.source_row_number OR NEW.raw_payload_json IS NOT OLD.raw_payload_json OR NEW.raw_amount_minor IS NOT OLD.raw_amount_minor OR NEW.currency IS NOT OLD.currency OR NEW.submitted_by IS NOT OLD.submitted_by OR NEW.created_at IS NOT OLD.created_at;
END;

CREATE TRIGGER source_no_delete BEFORE DELETE ON source_transactions
BEGIN
SELECT RAISE(ABORT,'retain original source') WHERE 1;
END;

CREATE TRIGGER import_actor BEFORE INSERT ON import_batches
BEGIN
SELECT RAISE(ABORT,'active member required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.imported_by AND m.status='ACTIVE' AND u.status='ACTIVE');
END;

CREATE TRIGGER classification_actor BEFORE INSERT ON classification_rules
BEGIN
SELECT RAISE(ABORT,'active admin required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.created_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
END;

CREATE TRIGGER match_confirm_insert BEFORE INSERT ON transaction_matches
WHEN NEW.status='CONFIRMED' AND NEW.match_type IN ('DUPLICATE','TRANSFER','CARD_PAYMENT')
BEGIN
SELECT RAISE(ABORT,'active admin required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.confirmed_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
  SELECT RAISE(ABORT,'confirmed group has multiple journal entries') WHERE (WITH RECURSIVE connected(id) AS (SELECT NEW.source_a_id UNION SELECT NEW.source_b_id UNION SELECT CASE WHEN m.source_a_id=c.id THEN m.source_b_id ELSE m.source_a_id END FROM transaction_matches m JOIN connected c ON (m.source_a_id=c.id OR m.source_b_id=c.id) WHERE m.ledger_id=NEW.ledger_id AND m.status='CONFIRMED' AND m.match_type IN ('DUPLICATE','TRANSFER','CARD_PAYMENT')) SELECT count(DISTINCT l.journal_entry_id) FROM connected c JOIN journal_source_links l ON l.ledger_id=NEW.ledger_id AND l.source_transaction_id=c.id)>1;
END;

CREATE TRIGGER match_related_insert BEFORE INSERT ON transaction_matches
WHEN NEW.status='CONFIRMED' AND NEW.match_type='RELATED'
BEGIN
SELECT RAISE(ABORT,'active admin required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.confirmed_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
END;

CREATE TRIGGER match_confirm_update BEFORE UPDATE ON transaction_matches
WHEN NEW.status='CONFIRMED' AND NEW.match_type IN ('DUPLICATE','TRANSFER','CARD_PAYMENT')
BEGIN
SELECT RAISE(ABORT,'active admin required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.confirmed_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
  SELECT RAISE(ABORT,'confirmed group has multiple journal entries') WHERE (WITH RECURSIVE connected(id) AS (SELECT NEW.source_a_id UNION SELECT NEW.source_b_id UNION SELECT CASE WHEN m.source_a_id=c.id THEN m.source_b_id ELSE m.source_a_id END FROM transaction_matches m JOIN connected c ON (m.source_a_id=c.id OR m.source_b_id=c.id) WHERE m.ledger_id=NEW.ledger_id AND m.status='CONFIRMED' AND m.match_type IN ('DUPLICATE','TRANSFER','CARD_PAYMENT') AND m.id<>OLD.id) SELECT count(DISTINCT l.journal_entry_id) FROM connected c JOIN journal_source_links l ON l.ledger_id=NEW.ledger_id AND l.source_transaction_id=c.id)>1;
END;

CREATE TRIGGER match_related_update BEFORE UPDATE ON transaction_matches
WHEN NEW.status='CONFIRMED' AND NEW.match_type='RELATED'
BEGIN
SELECT RAISE(ABORT,'active admin required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.confirmed_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
END;

CREATE TRIGGER transaction_matches_no_update BEFORE UPDATE ON transaction_matches
WHEN OLD.status='CONFIRMED'
BEGIN
SELECT RAISE(ABORT,'transaction_matches immutable') WHERE 1;
END;

CREATE TRIGGER transaction_matches_no_delete BEFORE DELETE ON transaction_matches
WHEN OLD.status='CONFIRMED'
BEGIN
SELECT RAISE(ABORT,'transaction_matches immutable') WHERE 1;
END;

CREATE TRIGGER source_link_insert BEFORE INSERT ON journal_source_links
BEGIN
SELECT RAISE(ABORT,'source group already linked elsewhere') WHERE EXISTS(WITH RECURSIVE connected(id) AS (SELECT NEW.source_transaction_id UNION SELECT CASE WHEN m.source_a_id=c.id THEN m.source_b_id ELSE m.source_a_id END FROM transaction_matches m JOIN connected c ON (m.source_a_id=c.id OR m.source_b_id=c.id) WHERE m.ledger_id=NEW.ledger_id AND m.status='CONFIRMED' AND m.match_type IN ('DUPLICATE','TRANSFER','CARD_PAYMENT')) SELECT 1 FROM connected c JOIN journal_source_links l ON l.ledger_id=NEW.ledger_id AND l.source_transaction_id=c.id WHERE l.journal_entry_id<>NEW.journal_entry_id);
  SELECT RAISE(ABORT,'zero source is evidence only; no posting link') WHERE EXISTS(SELECT 1 FROM source_transactions WHERE ledger_id=NEW.ledger_id AND id=NEW.source_transaction_id AND raw_amount_minor=0);
  SELECT RAISE(ABORT,'link source to original event') WHERE EXISTS(SELECT 1 FROM journal_entries WHERE ledger_id=NEW.ledger_id AND id=NEW.journal_entry_id AND entry_kind='REVERSAL');
  SELECT RAISE(ABORT,'source kind or status incompatible') WHERE EXISTS(SELECT 1 FROM source_transactions s JOIN journal_entries e ON e.ledger_id=s.ledger_id AND e.id=NEW.journal_entry_id WHERE s.ledger_id=NEW.ledger_id AND s.id=NEW.source_transaction_id AND ((s.record_kind='OPENING')<>(e.entry_kind='OPENING') OR (e.status='POSTED' AND (s.payment_mode='UNKNOWN' OR s.transaction_date>date('now','+9 hours')))));
END;

CREATE TRIGGER source_link_update BEFORE UPDATE ON journal_source_links
BEGIN
SELECT RAISE(ABORT,'source group already linked elsewhere') WHERE EXISTS(WITH RECURSIVE connected(id) AS (SELECT NEW.source_transaction_id UNION SELECT CASE WHEN m.source_a_id=c.id THEN m.source_b_id ELSE m.source_a_id END FROM transaction_matches m JOIN connected c ON (m.source_a_id=c.id OR m.source_b_id=c.id) WHERE m.ledger_id=NEW.ledger_id AND m.status='CONFIRMED' AND m.match_type IN ('DUPLICATE','TRANSFER','CARD_PAYMENT')) SELECT 1 FROM connected c JOIN journal_source_links l ON l.ledger_id=NEW.ledger_id AND l.source_transaction_id=c.id WHERE l.journal_entry_id<>NEW.journal_entry_id AND l.id<>OLD.id);
  SELECT RAISE(ABORT,'zero source is evidence only; no posting link') WHERE EXISTS(SELECT 1 FROM source_transactions WHERE ledger_id=NEW.ledger_id AND id=NEW.source_transaction_id AND raw_amount_minor=0);
  SELECT RAISE(ABORT,'link source to original event') WHERE EXISTS(SELECT 1 FROM journal_entries WHERE ledger_id=NEW.ledger_id AND id=NEW.journal_entry_id AND entry_kind='REVERSAL');
  SELECT RAISE(ABORT,'source kind or status incompatible') WHERE EXISTS(SELECT 1 FROM source_transactions s JOIN journal_entries e ON e.ledger_id=s.ledger_id AND e.id=NEW.journal_entry_id WHERE s.ledger_id=NEW.ledger_id AND s.id=NEW.source_transaction_id AND ((s.record_kind='OPENING')<>(e.entry_kind='OPENING') OR (e.status='POSTED' AND (s.payment_mode='UNKNOWN' OR s.transaction_date>date('now','+9 hours')))));
  SELECT RAISE(ABORT,'posted linkage immutable') WHERE EXISTS(SELECT 1 FROM journal_entries e WHERE e.ledger_id=OLD.ledger_id AND e.id=OLD.journal_entry_id AND (e.status='POSTED' OR EXISTS(SELECT 1 FROM period_closings WHERE ledger_id=e.ledger_id AND e.transaction_date BETWEEN period_start AND period_end))) OR EXISTS(SELECT 1 FROM journal_entries e WHERE e.ledger_id=NEW.ledger_id AND e.id=NEW.journal_entry_id AND (e.status='POSTED' OR EXISTS(SELECT 1 FROM period_closings WHERE ledger_id=e.ledger_id AND e.transaction_date BETWEEN period_start AND period_end)));
END;

CREATE TRIGGER source_link_delete BEFORE DELETE ON journal_source_links
BEGIN
SELECT RAISE(ABORT,'posted linkage immutable') WHERE EXISTS(SELECT 1 FROM journal_entries e WHERE e.ledger_id=OLD.ledger_id AND e.id=OLD.journal_entry_id AND (e.status='POSTED' OR EXISTS(SELECT 1 FROM period_closings WHERE ledger_id=e.ledger_id AND e.transaction_date BETWEEN period_start AND period_end)));
END;

CREATE TRIGGER valuation_check_insert BEFORE INSERT ON insurance_valuations
WHEN NEW.status='CONFIRMED'
BEGIN
SELECT RAISE(ABORT,'active admin required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.recorded_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
  SELECT RAISE(ABORT,'valuation supersedes wrong policy/date') WHERE NEW.supersedes_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM insurance_valuations WHERE ledger_id=NEW.ledger_id AND id=NEW.supersedes_id AND policy_id=NEW.policy_id AND as_of_date=NEW.as_of_date AND status='CONFIRMED');
END;

CREATE TRIGGER valuation_check_update BEFORE UPDATE ON insurance_valuations
WHEN NEW.status='CONFIRMED'
BEGIN
SELECT RAISE(ABORT,'active admin required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.recorded_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
  SELECT RAISE(ABORT,'valuation supersedes wrong policy/date') WHERE NEW.supersedes_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM insurance_valuations WHERE ledger_id=NEW.ledger_id AND id=NEW.supersedes_id AND policy_id=NEW.policy_id AND as_of_date=NEW.as_of_date AND status='CONFIRMED');
END;

CREATE TRIGGER insurance_valuations_no_update BEFORE UPDATE ON insurance_valuations
WHEN OLD.status='CONFIRMED'
BEGIN
SELECT RAISE(ABORT,'insurance_valuations immutable') WHERE 1;
END;

CREATE TRIGGER insurance_valuations_no_delete BEFORE DELETE ON insurance_valuations
WHEN OLD.status='CONFIRMED'
BEGIN
SELECT RAISE(ABORT,'insurance_valuations immutable') WHERE 1;
END;

CREATE TRIGGER occurrence_insert BEFORE INSERT ON recurring_occurrences
BEGIN
SELECT RAISE(ABORT,'inactive or past recurrence') WHERE NOT EXISTS(SELECT 1 FROM recurring_rules r WHERE r.ledger_id=NEW.ledger_id AND r.id=NEW.rule_id AND r.status='ACTIVE' AND NEW.expected_date>=r.start_date AND (r.end_date IS NULL OR NEW.expected_date<=r.end_date) AND (r.activation_cutoff IS NULL OR NEW.expected_date>r.activation_cutoff));
  SELECT RAISE(ABORT,'recurrence requires posted entry') WHERE NEW.state='CONFIRMED' AND NOT EXISTS(SELECT 1 FROM journal_entries WHERE ledger_id=NEW.ledger_id AND id=NEW.actual_entry_id AND status='POSTED');
END;

CREATE TRIGGER reconciliation_insert BEFORE INSERT ON account_reconciliations
WHEN NEW.state IN ('APPROVED','ADJUSTED')
BEGIN
SELECT RAISE(ABORT,'active admin required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.approved_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
  SELECT RAISE(ABORT,'invalid reconciliation entry') WHERE NEW.state='ADJUSTED' AND NOT EXISTS(SELECT 1 FROM journal_entries e JOIN journal_lines l ON l.ledger_id=e.ledger_id AND l.entry_id=e.id WHERE e.ledger_id=NEW.ledger_id AND e.id=NEW.adjustment_entry_id AND e.status='POSTED' AND e.entry_kind IN ('ADJUSTMENT','MIGRATION_ADJUSTMENT') AND l.account_id=NEW.account_id);
END;

CREATE TRIGGER occurrence_update BEFORE UPDATE ON recurring_occurrences
BEGIN
SELECT RAISE(ABORT,'inactive or past recurrence') WHERE NOT EXISTS(SELECT 1 FROM recurring_rules r WHERE r.ledger_id=NEW.ledger_id AND r.id=NEW.rule_id AND r.status='ACTIVE' AND NEW.expected_date>=r.start_date AND (r.end_date IS NULL OR NEW.expected_date<=r.end_date) AND (r.activation_cutoff IS NULL OR NEW.expected_date>r.activation_cutoff));
  SELECT RAISE(ABORT,'recurrence requires posted entry') WHERE NEW.state='CONFIRMED' AND NOT EXISTS(SELECT 1 FROM journal_entries WHERE ledger_id=NEW.ledger_id AND id=NEW.actual_entry_id AND status='POSTED');
END;

CREATE TRIGGER reconciliation_update BEFORE UPDATE ON account_reconciliations
WHEN NEW.state IN ('APPROVED','ADJUSTED')
BEGIN
SELECT RAISE(ABORT,'active admin required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.approved_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
  SELECT RAISE(ABORT,'invalid reconciliation entry') WHERE NEW.state='ADJUSTED' AND NOT EXISTS(SELECT 1 FROM journal_entries e JOIN journal_lines l ON l.ledger_id=e.ledger_id AND l.entry_id=e.id WHERE e.ledger_id=NEW.ledger_id AND e.id=NEW.adjustment_entry_id AND e.status='POSTED' AND e.entry_kind IN ('ADJUSTMENT','MIGRATION_ADJUSTMENT') AND l.account_id=NEW.account_id);
END;

CREATE TRIGGER mapping_insert BEFORE INSERT ON migration_mappings
WHEN NEW.mapping_status='CONFIRMED'
BEGIN
SELECT RAISE(ABORT,'active admin required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.reviewed_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
  SELECT RAISE(ABORT,'invalid mapping target') WHERE NOT ((NEW.entity_kind IN ('ACCOUNT','CATEGORY','SUBCATEGORY') AND EXISTS(SELECT 1 FROM accounts WHERE ledger_id=NEW.ledger_id AND id=NEW.target_id)) OR (NEW.entity_kind IN ('CARD') AND EXISTS(SELECT 1 FROM credit_cards WHERE ledger_id=NEW.ledger_id AND id=NEW.target_id)) OR (NEW.entity_kind IN ('RECURRING') AND EXISTS(SELECT 1 FROM recurring_rules WHERE ledger_id=NEW.ledger_id AND id=NEW.target_id)) OR (NEW.entity_kind IN ('TRANSACTION','OPENING') AND EXISTS(SELECT 1 FROM source_transactions WHERE ledger_id=NEW.ledger_id AND id=NEW.target_id)) OR (NEW.entity_kind IN ('MEMBER') AND EXISTS(SELECT 1 FROM ledger_members WHERE ledger_id=NEW.ledger_id AND id=NEW.target_id)));
END;

CREATE TRIGGER mapping_update BEFORE UPDATE ON migration_mappings
WHEN NEW.mapping_status='CONFIRMED'
BEGIN
SELECT RAISE(ABORT,'active admin required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.reviewed_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
  SELECT RAISE(ABORT,'invalid mapping target') WHERE NOT ((NEW.entity_kind IN ('ACCOUNT','CATEGORY','SUBCATEGORY') AND EXISTS(SELECT 1 FROM accounts WHERE ledger_id=NEW.ledger_id AND id=NEW.target_id)) OR (NEW.entity_kind IN ('CARD') AND EXISTS(SELECT 1 FROM credit_cards WHERE ledger_id=NEW.ledger_id AND id=NEW.target_id)) OR (NEW.entity_kind IN ('RECURRING') AND EXISTS(SELECT 1 FROM recurring_rules WHERE ledger_id=NEW.ledger_id AND id=NEW.target_id)) OR (NEW.entity_kind IN ('TRANSACTION','OPENING') AND EXISTS(SELECT 1 FROM source_transactions WHERE ledger_id=NEW.ledger_id AND id=NEW.target_id)) OR (NEW.entity_kind IN ('MEMBER') AND EXISTS(SELECT 1 FROM ledger_members WHERE ledger_id=NEW.ledger_id AND id=NEW.target_id)));
END;

CREATE TRIGGER change_request_insert BEFORE INSERT ON change_requests
BEGIN
SELECT RAISE(ABORT,'active member required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.requested_by AND m.status='ACTIVE' AND u.status='ACTIVE');
  SELECT RAISE(ABORT,'request own posted entry or admin') WHERE NEW.status<>'PENDING' OR NOT EXISTS(SELECT 1 FROM journal_entries WHERE ledger_id=NEW.ledger_id AND id=NEW.journal_entry_id AND status='POSTED') OR (NOT EXISTS(SELECT 1 FROM journal_entries WHERE ledger_id=NEW.ledger_id AND id=NEW.journal_entry_id AND created_by=NEW.requested_by) AND NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.requested_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN'));
END;

CREATE TRIGGER change_request_decide BEFORE UPDATE ON change_requests
WHEN NEW.status<>'PENDING' OR OLD.status<>'PENDING'
BEGIN
SELECT RAISE(ABORT,'request history immutable') WHERE OLD.status<>'PENDING' OR NEW.requested_by<>OLD.requested_by OR NEW.journal_entry_id<>OLD.journal_entry_id OR NEW.proposed_json<>OLD.proposed_json OR NEW.reason<>OLD.reason OR NEW.request_kind<>OLD.request_kind;
  SELECT RAISE(ABORT,'active admin required') WHERE NOT EXISTS (SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers g ON g.id=m.ledger_id WHERE g.status='ACTIVE' AND m.ledger_id=NEW.ledger_id AND m.user_id=NEW.decided_by AND m.status='ACTIVE' AND u.status='ACTIVE' AND m.role='ADMIN');
  SELECT RAISE(ABORT,'approved request needs posted correction') WHERE NEW.status='APPROVED' AND NOT EXISTS(SELECT 1 FROM journal_entries WHERE ledger_id=NEW.ledger_id AND id=NEW.correction_entry_id AND status='POSTED' AND ((entry_kind='REVERSAL' AND reversed_entry_id=NEW.journal_entry_id) OR entry_kind='ADJUSTMENT'));
END;

CREATE TRIGGER change_request_no_delete BEFORE DELETE ON change_requests
BEGIN
SELECT RAISE(ABORT,'retain request history') WHERE 1;
END;

CREATE TRIGGER users_no_replace_id BEFORE INSERT ON users
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM users WHERE id=NEW.id);
END;

CREATE TRIGGER auth_identities_no_replace_id BEFORE INSERT ON auth_identities
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM auth_identities WHERE id=NEW.id);
END;

CREATE TRIGGER auth_sessions_no_replace_id BEFORE INSERT ON auth_sessions
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM auth_sessions WHERE id=NEW.id);
END;

CREATE TRIGGER families_no_replace_id BEFORE INSERT ON families
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM families WHERE id=NEW.id);
END;

CREATE TRIGGER family_members_no_replace_id BEFORE INSERT ON family_members
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM family_members WHERE id=NEW.id);
END;

CREATE TRIGGER ledgers_no_replace_id BEFORE INSERT ON ledgers
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM ledgers WHERE id=NEW.id);
END;

CREATE TRIGGER ledger_members_no_replace_id BEFORE INSERT ON ledger_members
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM ledger_members WHERE id=NEW.id);
END;

CREATE TRIGGER invitations_no_replace_id BEFORE INSERT ON invitations
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM invitations WHERE id=NEW.id);
END;

CREATE TRIGGER accounts_no_replace_id BEFORE INSERT ON accounts
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM accounts WHERE id=NEW.id);
END;

CREATE TRIGGER bank_accounts_no_replace_id BEFORE INSERT ON bank_accounts
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM bank_accounts WHERE id=NEW.id);
END;

CREATE TRIGGER credit_cards_no_replace_id BEFORE INSERT ON credit_cards
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM credit_cards WHERE id=NEW.id);
END;

CREATE TRIGGER loans_no_replace_id BEFORE INSERT ON loans
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM loans WHERE id=NEW.id);
END;

CREATE TRIGGER installment_schedules_no_replace_id BEFORE INSERT ON installment_schedules
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM installment_schedules WHERE id=NEW.id);
END;

CREATE TRIGGER insurance_policies_no_replace_id BEFORE INSERT ON insurance_policies
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM insurance_policies WHERE id=NEW.id);
END;

CREATE TRIGGER insurance_valuations_no_replace_id BEFORE INSERT ON insurance_valuations
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM insurance_valuations WHERE id=NEW.id);
END;

CREATE TRIGGER journal_entries_no_replace_id BEFORE INSERT ON journal_entries
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM journal_entries WHERE id=NEW.id);
END;

CREATE TRIGGER journal_lines_no_replace_id BEFORE INSERT ON journal_lines
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM journal_lines WHERE id=NEW.id);
END;

CREATE TRIGGER expense_allocations_no_replace_id BEFORE INSERT ON expense_allocations
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM expense_allocations WHERE id=NEW.id);
END;

CREATE TRIGGER journal_source_links_no_replace_id BEFORE INSERT ON journal_source_links
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM journal_source_links WHERE id=NEW.id);
END;

CREATE TRIGGER import_batches_no_replace_id BEFORE INSERT ON import_batches
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM import_batches WHERE id=NEW.id);
END;

CREATE TRIGGER import_profiles_no_replace_id BEFORE INSERT ON import_profiles
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM import_profiles WHERE id=NEW.id);
END;

CREATE TRIGGER source_transactions_no_replace_id BEFORE INSERT ON source_transactions
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM source_transactions WHERE id=NEW.id);
END;

CREATE TRIGGER transaction_matches_no_replace_id BEFORE INSERT ON transaction_matches
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM transaction_matches WHERE id=NEW.id);
END;

CREATE TRIGGER classification_rules_no_replace_id BEFORE INSERT ON classification_rules
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM classification_rules WHERE id=NEW.id);
END;

CREATE TRIGGER recurring_rules_no_replace_id BEFORE INSERT ON recurring_rules
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM recurring_rules WHERE id=NEW.id);
END;

CREATE TRIGGER recurring_occurrences_no_replace_id BEFORE INSERT ON recurring_occurrences
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM recurring_occurrences WHERE id=NEW.id);
END;

CREATE TRIGGER account_reconciliations_no_replace_id BEFORE INSERT ON account_reconciliations
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM account_reconciliations WHERE id=NEW.id);
END;

CREATE TRIGGER audit_logs_no_replace_id BEFORE INSERT ON audit_logs
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM audit_logs WHERE id=NEW.id);
END;

CREATE TRIGGER period_closings_no_replace_id BEFORE INSERT ON period_closings
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM period_closings WHERE id=NEW.id);
END;

CREATE TRIGGER backup_records_no_replace_id BEFORE INSERT ON backup_records
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM backup_records WHERE id=NEW.id);
END;

CREATE TRIGGER migration_mappings_no_replace_id BEFORE INSERT ON migration_mappings
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM migration_mappings WHERE id=NEW.id);
END;

CREATE TRIGGER change_requests_no_replace_id BEFORE INSERT ON change_requests
BEGIN
SELECT RAISE(ABORT,'existing id; use explicit update') WHERE EXISTS(SELECT 1 FROM change_requests WHERE id=NEW.id);
END;

CREATE TRIGGER auth_identities_no_replace_alt BEFORE INSERT ON auth_identities
BEGIN
SELECT RAISE(ABORT,'existing alternate identity') WHERE EXISTS(SELECT 1 FROM auth_identities WHERE (provider=NEW.provider AND provider_subject=NEW.provider_subject) OR (user_id=NEW.user_id AND provider=NEW.provider));
END;

CREATE TRIGGER auth_sessions_no_replace_alt BEFORE INSERT ON auth_sessions
BEGIN
SELECT RAISE(ABORT,'existing alternate identity') WHERE EXISTS(SELECT 1 FROM auth_sessions WHERE token_hash=NEW.token_hash);
END;

CREATE TRIGGER ledger_members_no_replace_alt BEFORE INSERT ON ledger_members
BEGIN
SELECT RAISE(ABORT,'existing alternate identity') WHERE EXISTS(SELECT 1 FROM ledger_members WHERE ledger_id=NEW.ledger_id AND user_id=NEW.user_id);
END;

CREATE TRIGGER invitations_no_replace_alt BEFORE INSERT ON invitations
BEGIN
SELECT RAISE(ABORT,'existing alternate identity') WHERE EXISTS(SELECT 1 FROM invitations WHERE token_hash=NEW.token_hash);
END;

CREATE TRIGGER journal_source_links_no_replace_alt BEFORE INSERT ON journal_source_links
BEGIN
SELECT RAISE(ABORT,'existing alternate identity') WHERE EXISTS(SELECT 1 FROM journal_source_links WHERE ledger_id=NEW.ledger_id AND source_transaction_id=NEW.source_transaction_id);
END;

CREATE TRIGGER import_batches_no_replace_alt BEFORE INSERT ON import_batches
BEGIN
SELECT RAISE(ABORT,'existing alternate identity') WHERE EXISTS(SELECT 1 FROM import_batches WHERE ledger_id=NEW.ledger_id AND source_type=NEW.source_type AND file_sha256=NEW.file_sha256);
END;

CREATE TRIGGER source_transactions_no_replace_alt BEFORE INSERT ON source_transactions
BEGIN
SELECT RAISE(ABORT,'existing alternate identity') WHERE EXISTS(SELECT 1 FROM source_transactions WHERE ledger_id=NEW.ledger_id AND ((source_type='ONBLUR' AND NEW.source_type='ONBLUR' AND source_book_key=NEW.source_book_key AND source_type_code=NEW.source_type_code AND source_record_id=NEW.source_record_id AND NEW.source_record_id<>'') OR (source_type<>'ONBLUR' AND source_type=NEW.source_type AND source_account_key=NEW.source_account_key AND source_type_code=NEW.source_type_code AND source_record_id=NEW.source_record_id AND NEW.source_record_id<>'') OR (source_type=NEW.source_type AND source_file_sha256=NEW.source_file_sha256 AND source_row_number=NEW.source_row_number) OR (import_batch_id=NEW.import_batch_id AND export_row_key=NEW.export_row_key)));
END;

CREATE TRIGGER transaction_matches_no_replace_alt BEFORE INSERT ON transaction_matches
BEGIN
SELECT RAISE(ABORT,'existing alternate identity') WHERE EXISTS(SELECT 1 FROM transaction_matches WHERE ledger_id=NEW.ledger_id AND source_a_id=NEW.source_a_id AND source_b_id=NEW.source_b_id AND match_type=NEW.match_type);
END;

CREATE TRIGGER insurance_valuations_no_replace_alt BEFORE INSERT ON insurance_valuations
BEGIN
SELECT RAISE(ABORT,'existing alternate identity') WHERE EXISTS(SELECT 1 FROM insurance_valuations WHERE ledger_id=NEW.ledger_id AND (supersedes_id=NEW.supersedes_id OR (status='CONFIRMED' AND NEW.status='CONFIRMED' AND supersedes_id IS NULL AND NEW.supersedes_id IS NULL AND policy_id=NEW.policy_id AND as_of_date=NEW.as_of_date)));
END;

CREATE TRIGGER change_requests_no_replace_alt BEFORE INSERT ON change_requests
BEGIN
SELECT RAISE(ABORT,'existing alternate identity') WHERE EXISTS(SELECT 1 FROM change_requests WHERE ledger_id=NEW.ledger_id AND journal_entry_id=NEW.journal_entry_id AND ((requested_by=NEW.requested_by AND status='PENDING' AND NEW.status='PENDING') OR (status='APPROVED' AND NEW.status='APPROVED')));
END;

CREATE TRIGGER change_request_body_fixed BEFORE UPDATE ON change_requests
WHEN NEW.requested_by<>OLD.requested_by OR NEW.journal_entry_id<>OLD.journal_entry_id OR NEW.proposed_json<>OLD.proposed_json OR NEW.reason<>OLD.reason OR NEW.request_kind<>OLD.request_kind
BEGIN
SELECT RAISE(ABORT,'request body immutable') WHERE 1;
END;

CREATE TRIGGER installment_check_insert BEFORE INSERT ON installment_schedules
BEGIN
SELECT RAISE(ABORT,'installment requires posted card purchase') WHERE NOT EXISTS(SELECT 1 FROM journal_entries e JOIN journal_lines l ON l.ledger_id=e.ledger_id AND l.entry_id=e.id JOIN credit_cards c ON c.ledger_id=l.ledger_id AND c.account_id=l.account_id WHERE e.ledger_id=NEW.ledger_id AND e.id=NEW.purchase_entry_id AND e.status='POSTED' AND l.credit_minor>0 AND c.id=NEW.card_id);
  SELECT RAISE(ABORT,'inconsistent installment plan') WHERE EXISTS(SELECT 1 FROM installment_schedules WHERE ledger_id=NEW.ledger_id AND purchase_entry_id=NEW.purchase_entry_id AND (card_id<>NEW.card_id OR installment_total<>NEW.installment_total));
  SELECT RAISE(ABORT,'installments exceed purchase principal') WHERE NEW.principal_minor+(SELECT coalesce(sum(principal_minor),0) FROM installment_schedules WHERE ledger_id=NEW.ledger_id AND purchase_entry_id=NEW.purchase_entry_id)>(SELECT coalesce(sum(l.credit_minor-l.debit_minor),0) FROM journal_lines l JOIN credit_cards c ON c.ledger_id=l.ledger_id AND c.account_id=l.account_id WHERE l.ledger_id=NEW.ledger_id AND l.entry_id=NEW.purchase_entry_id AND c.id=NEW.card_id);
  SELECT RAISE(ABORT,'invalid installment payment') WHERE NEW.status='PAID' AND (NEW.payment_entry_id=NEW.purchase_entry_id OR NOT EXISTS(SELECT 1 FROM journal_entries e JOIN journal_lines l ON l.ledger_id=e.ledger_id AND l.entry_id=e.id JOIN credit_cards c ON c.ledger_id=l.ledger_id AND c.account_id=l.account_id WHERE e.ledger_id=NEW.ledger_id AND e.id=NEW.payment_entry_id AND e.status='POSTED' AND l.debit_minor>0 AND c.id=NEW.card_id));
END;

CREATE TRIGGER installment_check_update BEFORE UPDATE ON installment_schedules
BEGIN
SELECT RAISE(ABORT,'installment requires posted card purchase') WHERE NOT EXISTS(SELECT 1 FROM journal_entries e JOIN journal_lines l ON l.ledger_id=e.ledger_id AND l.entry_id=e.id JOIN credit_cards c ON c.ledger_id=l.ledger_id AND c.account_id=l.account_id WHERE e.ledger_id=NEW.ledger_id AND e.id=NEW.purchase_entry_id AND e.status='POSTED' AND l.credit_minor>0 AND c.id=NEW.card_id);
  SELECT RAISE(ABORT,'inconsistent installment plan') WHERE EXISTS(SELECT 1 FROM installment_schedules WHERE ledger_id=NEW.ledger_id AND purchase_entry_id=NEW.purchase_entry_id AND (card_id<>NEW.card_id OR installment_total<>NEW.installment_total) AND id<>OLD.id);
  SELECT RAISE(ABORT,'installments exceed purchase principal') WHERE NEW.principal_minor+(SELECT coalesce(sum(principal_minor),0) FROM installment_schedules WHERE ledger_id=NEW.ledger_id AND purchase_entry_id=NEW.purchase_entry_id AND id<>OLD.id)>(SELECT coalesce(sum(l.credit_minor-l.debit_minor),0) FROM journal_lines l JOIN credit_cards c ON c.ledger_id=l.ledger_id AND c.account_id=l.account_id WHERE l.ledger_id=NEW.ledger_id AND l.entry_id=NEW.purchase_entry_id AND c.id=NEW.card_id);
  SELECT RAISE(ABORT,'invalid installment payment') WHERE NEW.status='PAID' AND (NEW.payment_entry_id=NEW.purchase_entry_id OR NOT EXISTS(SELECT 1 FROM journal_entries e JOIN journal_lines l ON l.ledger_id=e.ledger_id AND l.entry_id=e.id JOIN credit_cards c ON c.ledger_id=l.ledger_id AND c.account_id=l.account_id WHERE e.ledger_id=NEW.ledger_id AND e.id=NEW.payment_entry_id AND e.status='POSTED' AND l.debit_minor>0 AND c.id=NEW.card_id));
END;

CREATE TRIGGER installment_schedules_no_update BEFORE UPDATE ON installment_schedules
WHEN OLD.status='PAID'
BEGIN
SELECT RAISE(ABORT,'installment_schedules immutable') WHERE 1;
END;

CREATE TRIGGER installment_schedules_no_delete BEFORE DELETE ON installment_schedules
WHEN OLD.status='PAID'
BEGIN
SELECT RAISE(ABORT,'installment_schedules immutable') WHERE 1;
END;

-- Reporting views (all ledgers; NEVER expose unfiltered to clients).
CREATE VIEW v_posted_account_balances AS
 SELECT a.ledger_id,a.id AS account_id,a.type,
 coalesce(sum(CASE WHEN e.id IS NOT NULL THEN CASE WHEN a.type IN ('ASSET','EXPENSE') THEN l.debit_minor-l.credit_minor ELSE l.credit_minor-l.debit_minor END ELSE 0 END),0) AS balance_minor
 FROM accounts a LEFT JOIN journal_lines l ON l.ledger_id=a.ledger_id AND l.account_id=a.id
 LEFT JOIN journal_entries e ON e.ledger_id=l.ledger_id AND e.id=l.entry_id AND e.status='POSTED'
 GROUP BY a.ledger_id,a.id,a.type;
CREATE VIEW v_expense_attribution AS
 SELECT e.ledger_id,e.transaction_date,l.account_id,x.attribution_type,x.member_id,
 CASE WHEN l.debit_minor>0 THEN x.amount_minor ELSE -x.amount_minor END AS expense_minor
 FROM journal_entries e JOIN journal_lines l ON l.ledger_id=e.ledger_id AND l.entry_id=e.id
 JOIN expense_allocations x ON x.ledger_id=l.ledger_id AND x.journal_line_id=l.id
 WHERE e.status='POSTED';
-- Premium markers are confirmed by the application from actual payment evidence.
-- A verified baseline is required for a complete cumulative total.
CREATE VIEW v_insurance_paid_totals AS
 SELECT p.ledger_id,p.id AS policy_id,p.legacy_paid_baseline_minor,p.baseline_date,
 CASE WHEN p.legacy_paid_baseline_minor IS NULL THEN NULL ELSE p.legacy_paid_baseline_minor+coalesce(sum(CASE WHEN e.id IS NOT NULL AND e.transaction_date>p.baseline_date THEN l.premium_delta_minor ELSE 0 END),0) END AS cumulative_paid_minor
 FROM insurance_policies p LEFT JOIN journal_lines l ON l.ledger_id=p.ledger_id AND l.insurance_policy_id=p.id
 LEFT JOIN journal_entries e ON e.ledger_id=l.ledger_id AND e.id=l.entry_id AND e.status='POSTED'
 GROUP BY p.ledger_id,p.id,p.legacy_paid_baseline_minor,p.baseline_date;
CREATE VIEW v_current_insurance_values AS
 SELECT p.ledger_id,p.id AS policy_id,p.account_id,p.legacy_paid_baseline_minor,p.baseline_date,
 v.value_minor,v.as_of_date,v.valuation_basis
 FROM insurance_policies p LEFT JOIN insurance_valuations v ON v.ledger_id=p.ledger_id AND v.id=(
 SELECT a.id FROM insurance_valuations a WHERE a.ledger_id=p.ledger_id AND a.policy_id=p.id AND a.status='CONFIRMED' AND a.as_of_date<=date('now','+9 hours')
 AND NOT EXISTS(SELECT 1 FROM insurance_valuations b WHERE b.ledger_id=a.ledger_id AND b.supersedes_id=a.id AND b.status='CONFIRMED')
 ORDER BY a.as_of_date DESC,a.created_at DESC,a.id DESC LIMIT 1);
CREATE VIEW v_current_net_assets AS
 SELECT l.id AS ledger_id,
 coalesce(sum(CASE WHEN b.type='ASSET' THEN b.balance_minor WHEN b.type='LIABILITY' THEN -b.balance_minor ELSE 0 END),0) AS book_net_assets_minor,
 coalesce(sum(CASE WHEN b.type='ASSET' THEN CASE WHEN i.policy_id IS NOT NULL THEN coalesce(i.value_minor,0) ELSE b.balance_minor END WHEN b.type='LIABILITY' THEN -b.balance_minor ELSE 0 END),0) AS valued_known_subtotal_minor,
 sum(CASE WHEN i.policy_id IS NOT NULL AND i.value_minor IS NULL THEN 1 ELSE 0 END) AS unvalued_insurance_count
 FROM ledgers l LEFT JOIN v_posted_account_balances b ON b.ledger_id=l.id
 LEFT JOIN v_current_insurance_values i ON i.ledger_id=b.ledger_id AND i.account_id=b.account_id
 GROUP BY l.id;
-- end schema
