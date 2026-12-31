-- Per-key granular MCP capability overrides (nullable JSON; defaults derive from key mode).
ALTER TABLE api_keys ADD COLUMN mcp_permissions_json TEXT;
