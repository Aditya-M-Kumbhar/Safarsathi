CREATE INDEX revenue_weights_paid_at ON revenue_weights (paid_at);
CREATE INDEX community_polls_recent ON community_polls (community_id, created_at DESC);
