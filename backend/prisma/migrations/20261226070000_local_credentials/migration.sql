ALTER TABLE users
  ADD COLUMN username VARCHAR(32),
  ADD COLUMN password_hash TEXT,
  ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT users_username_lowercase CHECK (username = lower(username));

CREATE UNIQUE INDEX users_username_key ON users (username);
CREATE UNIQUE INDEX users_email_lower_key ON users (lower(email));
