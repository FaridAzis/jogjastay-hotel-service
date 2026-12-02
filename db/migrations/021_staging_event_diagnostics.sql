-- Staging-only diagnostics. No event payload, PII, secret or raw exception.
CREATE TABLE IF NOT EXISTS booking_event_staging_diagnostics (provider TEXT PRIMARY KEY CHECK(provider IN ('transport','wisata')), attempt_ms INTEGER NOT NULL, code TEXT NOT NULL CHECK(length(code)<=64));
