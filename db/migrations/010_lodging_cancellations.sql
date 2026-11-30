-- Incoming partner cancellation journal; separate from outbound origin refunds.
CREATE TABLE IF NOT EXISTS lodging_cancellations (
 partner_id INTEGER NOT NULL REFERENCES api_clients(id),
 idem_key TEXT NOT NULL,
 hold_id TEXT NOT NULL UNIQUE REFERENCES lodging_holds(id),
 fingerprint TEXT NOT NULL,
 refund_amount INTEGER NOT NULL CHECK(refund_amount>=0),
 payment_state TEXT NOT NULL CHECK(payment_state IN ('paid','refunded','partially_refunded','not_applicable')),
 created_at TEXT NOT NULL,
 PRIMARY KEY(partner_id,idem_key)
);
