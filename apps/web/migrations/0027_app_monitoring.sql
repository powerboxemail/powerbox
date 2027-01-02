ALTER TABLE app_builds ADD COLUMN submitted_by_mcp INTEGER NOT NULL DEFAULT 0;
CREATE INDEX app_builds_recent ON app_builds(updated_at DESC);
CREATE INDEX app_runs_recent ON app_runs(at, duration_ms, (error IS NOT NULL));
CREATE INDEX app_activity_recent ON app_activity(at, app_id)
  WHERE status IN ('applied','downgraded');
CREATE INDEX app_usage_by_day ON app_usage(day, app_id);

CREATE TABLE app_ai_usage (
  day TEXT NOT NULL,
  provider TEXT NOT NULL,
  purpose TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, provider, purpose)
);
