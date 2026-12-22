CREATE TABLE community_chat (
  id uuid PRIMARY KEY,
  community_id uuid NOT NULL REFERENCES communities(id),
  actor_id uuid NOT NULL REFERENCES people(id),
  body text NOT NULL CHECK(length(body) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX community_chat_recent ON community_chat(community_id,created_at DESC);
CREATE INDEX community_chat_expiry ON community_chat(created_at);
CREATE TABLE community_polls (
  id uuid PRIMARY KEY,
  community_id uuid NOT NULL REFERENCES communities(id),
  question text NOT NULL CHECK(length(question) BETWEEN 5 AND 200),
  created_by uuid NOT NULL REFERENCES people(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz
);
CREATE UNIQUE INDEX community_one_open_poll ON community_polls(community_id) WHERE closed_at IS NULL;
CREATE TABLE community_poll_options (
  poll_id uuid NOT NULL REFERENCES community_polls(id) ON DELETE CASCADE,
  candidate_id uuid NOT NULL REFERENCES people(id),
  PRIMARY KEY(poll_id,candidate_id)
);
CREATE TABLE community_poll_votes (
  poll_id uuid NOT NULL REFERENCES community_polls(id) ON DELETE CASCADE,
  voter_id uuid NOT NULL REFERENCES people(id),
  candidate_id uuid NOT NULL,
  PRIMARY KEY(poll_id,voter_id),
  FOREIGN KEY(poll_id,candidate_id) REFERENCES community_poll_options(poll_id,candidate_id)
);
CREATE TABLE community_bank_details (
  community_id uuid NOT NULL REFERENCES communities(id),
  beneficiary_id uuid NOT NULL REFERENCES people(id),
  sealed text NOT NULL,
  last_four text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(community_id,beneficiary_id)
);
CREATE TABLE community_payout_records (
  id uuid PRIMARY KEY,
  community_id uuid NOT NULL REFERENCES communities(id),
  beneficiary_id uuid NOT NULL REFERENCES people(id),
  gross_minor bigint NOT NULL CHECK(gross_minor>0),
  tax_minor bigint NOT NULL CHECK(tax_minor>=0 AND tax_minor<=gross_minor),
  reference text NOT NULL CHECK(length(reference) BETWEEN 3 AND 120),
  recorded_by uuid NOT NULL REFERENCES people(id),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(community_id,beneficiary_id,reference)
);
ALTER TABLE community_chat ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_polls ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_poll_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_poll_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_bank_details ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_payout_records ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='safar_runtime') THEN
    GRANT SELECT,INSERT,DELETE ON community_chat TO safar_runtime;
    GRANT SELECT,INSERT,UPDATE ON community_polls,community_poll_votes,community_bank_details TO safar_runtime;
    GRANT SELECT,INSERT ON community_poll_options,community_payout_records TO safar_runtime;
    CREATE POLICY community_chat_runtime ON community_chat TO safar_runtime USING(true) WITH CHECK(true);
    CREATE POLICY community_polls_runtime ON community_polls TO safar_runtime USING(true) WITH CHECK(true);
    CREATE POLICY community_poll_options_runtime ON community_poll_options TO safar_runtime USING(true) WITH CHECK(true);
    CREATE POLICY community_poll_votes_runtime ON community_poll_votes TO safar_runtime USING(true) WITH CHECK(true);
    CREATE POLICY community_bank_runtime ON community_bank_details TO safar_runtime USING(true) WITH CHECK(true);
    CREATE POLICY community_payout_runtime ON community_payout_records TO safar_runtime USING(true) WITH CHECK(true);
  END IF;
END $$;
