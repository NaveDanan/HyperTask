CREATE TABLE hypercloud.reminders (
  workspace_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  id uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  input jsonb NOT NULL,
  due_at timestamptz NOT NULL,
  email_enabled boolean NOT NULL,
  deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  email_sent_at timestamptz,
  email_claim_id uuid,
  email_claimed_at timestamptz,
  email_uncertain boolean NOT NULL DEFAULT false,
  email_attempts integer NOT NULL DEFAULT 0,
  email_retry_at timestamptz NOT NULL DEFAULT '-infinity',
  PRIMARY KEY (workspace_id, owner_id, id)
);

CREATE INDEX reminders_email_due ON hypercloud.reminders (due_at, email_retry_at)
  WHERE email_enabled AND NOT deleted AND email_sent_at IS NULL AND email_claim_id IS NULL;
