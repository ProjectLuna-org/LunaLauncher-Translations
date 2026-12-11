-- SPDX-License-Identifier: MPL-2.0
CREATE TABLE drafts (
  user_id INTEGER NOT NULL,
  project TEXT NOT NULL,
  locale TEXT NOT NULL,
  revision TEXT NOT NULL,
  edits TEXT NOT NULL,
  markers TEXT NOT NULL,
  PRIMARY KEY (user_id, project, locale)
);
CREATE INDEX draft_language ON drafts(project, locale);

CREATE TABLE submissions (
  pr INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  project TEXT NOT NULL,
  locale TEXT NOT NULL,
  markers TEXT NOT NULL,
  keys_json TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'open',
  checked_at INTEGER NOT NULL DEFAULT 0,
  merged_at TEXT,
  merge_sha TEXT
);
CREATE INDEX submission_language ON submissions(project, locale, state, checked_at);
