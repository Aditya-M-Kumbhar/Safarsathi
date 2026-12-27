CREATE TABLE IF NOT EXISTS route_cache (
  cache_key text PRIMARY KEY,
  provider text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('drive', 'walk')),
  route jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS route_cache_expiry ON route_cache(expires_at);
