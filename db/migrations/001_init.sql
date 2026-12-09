-- Enquiries submitted through the contact form.
-- Idempotent: safe to run against a database where the table already exists
-- (earlier versions created it at runtime).

CREATE TABLE IF NOT EXISTS submissions (
  id          uuid PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  name        text NOT NULL,
  email       text NOT NULL,
  position    text NOT NULL DEFAULT '',
  level       text NOT NULL DEFAULT '',
  interest    text NOT NULL DEFAULT '',
  message     text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'new',
  notes       text NOT NULL DEFAULT ''
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'submissions_status_check' AND conrelid = 'submissions'::regclass
  ) THEN
    ALTER TABLE submissions
      ADD CONSTRAINT submissions_status_check
      CHECK (status IN ('new', 'in_progress', 'resolved', 'archived'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS submissions_created_at_idx ON submissions (created_at DESC);
