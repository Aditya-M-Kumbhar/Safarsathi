ALTER TABLE meeting_points ADD COLUMN source text NOT NULL DEFAULT 'vetted';
ALTER TABLE meeting_points ALTER COLUMN vetted_at DROP NOT NULL,
  ALTER COLUMN evidence_ref DROP NOT NULL, ALTER COLUMN approved_until DROP NOT NULL;
ALTER TABLE meeting_points ADD CHECK (
  (source='vetted' AND vetted_at IS NOT NULL AND evidence_ref IS NOT NULL AND approved_until IS NOT NULL)
  OR (source='driver' AND vetted_at IS NULL AND evidence_ref IS NULL AND approved_until IS NULL)
);
