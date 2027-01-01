-- RFC 7591 dynamic OAuth 2.1 clients for remote MCP connectors (Claude, Cursor, ChatGPT, etc.).
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_name TEXT NOT NULL,
  redirect_uris_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
