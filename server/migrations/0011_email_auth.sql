-- Passwordless email magic-link sign-in tokens (PLAN §5c step 5).
-- Raw email addresses and raw tokens are never stored: only keyed HMAC hashes
-- of the email and SHA-256 hashes of the one-time token.
CREATE TABLE IF NOT EXISTS email_tokens (
  token_hash TEXT PRIMARY KEY,
  email_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_email_tokens_expires ON email_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_email_tokens_email ON email_tokens(email_hash, created_at);
