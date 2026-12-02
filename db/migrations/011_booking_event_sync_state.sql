-- Durable scheduler state, scoped per partner and environment.
CREATE TABLE IF NOT EXISTS booking_event_sync_state (
 scope TEXT NOT NULL, provider TEXT NOT NULL,
 failures INTEGER NOT NULL DEFAULT 0, next_attempt_ms INTEGER NOT NULL DEFAULT 0,
 lease_id TEXT, last_attempt_ms INTEGER, last_success_ms INTEGER,
 sync_state TEXT NOT NULL DEFAULT 'lagging' CHECK(sync_state IN ('current','lagging','failed')),
 PRIMARY KEY(scope,provider)
);
