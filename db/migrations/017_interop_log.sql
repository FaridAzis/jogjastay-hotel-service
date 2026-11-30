CREATE TABLE IF NOT EXISTS interop_log (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, correlation_id TEXT, trace_id TEXT, event_id TEXT,
 transaction_id TEXT, request_id TEXT, source TEXT NOT NULL,target TEXT NOT NULL,direction TEXT NOT NULL,
 operation TEXT NOT NULL,contract_version TEXT NOT NULL,http_status INTEGER,business_status TEXT,
 latency_ms INTEGER,retry_count INTEGER NOT NULL,error_code TEXT,before_json TEXT,after_json TEXT,
 receiver_action TEXT,created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS interop_log_correlation ON interop_log(correlation_id,seq);
CREATE INDEX IF NOT EXISTS interop_log_created ON interop_log(created_at);
