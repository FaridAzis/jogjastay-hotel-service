-- Cloudflare D1 bootstrap from Hotel Service demo schema.

-- Contains schema ONLY and no production user accounts/booking records.

-- Foreign keys are enabled by Cloudflare D1.

CREATE TABLE hotels (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT NOT NULL, city TEXT NOT NULL,
      rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5)
    , description TEXT NOT NULL DEFAULT '', image_url TEXT NOT NULL DEFAULT '', area TEXT NOT NULL DEFAULT '');

CREATE TABLE rooms (
      id TEXT PRIMARY KEY,
      hotel_id TEXT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
      room_type TEXT NOT NULL,
      price_per_night INTEGER NOT NULL CHECK (price_per_night >= 0),
      capacity INTEGER NOT NULL CHECK (capacity > 0),
      total_units INTEGER NOT NULL CHECK (total_units >= 0)
    , description TEXT NOT NULL DEFAULT '', facilities TEXT NOT NULL DEFAULT '', image_url TEXT NOT NULL DEFAULT '', size_m2 INTEGER NOT NULL DEFAULT 0, bed_type TEXT NOT NULL DEFAULT '');

CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);

CREATE TABLE users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name          TEXT NOT NULL,
      role          TEXT NOT NULL CHECK (role IN ('admin','receptionist')),
      password_hash TEXT NOT NULL,
      active        INTEGER NOT NULL DEFAULT 1,
      created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL
    );

CREATE TABLE api_clients (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      name         TEXT NOT NULL UNIQUE,
      token_hash   TEXT NOT NULL UNIQUE,
      token_prefix TEXT NOT NULL,
      active       INTEGER NOT NULL DEFAULT 1,
      created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      last_used_at TEXT
    );

CREATE TABLE activity_log (
      id     INTEGER PRIMARY KEY AUTOINCREMENT,
      at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      actor  TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT ''
    );

CREATE TABLE idempotency_keys (
      key        TEXT PRIMARY KEY,
      response   TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    , request_hash TEXT NOT NULL DEFAULT '');

CREATE TABLE bookings (
    id             TEXT PRIMARY KEY,
    hotel_id       TEXT NOT NULL REFERENCES hotels(id),
    room_id        TEXT NOT NULL REFERENCES rooms(id),
    guest_name     TEXT NOT NULL,
    guest_email    TEXT NOT NULL DEFAULT '',
    guest_phone    TEXT NOT NULL DEFAULT '',
    guests         INTEGER NOT NULL DEFAULT 1,
    check_in_date  TEXT NOT NULL,
    check_out_date TEXT NOT NULL,
    total_price    INTEGER NOT NULL,
    status         TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','checked_in','checked_out','cancelled')),
    source         TEXT NOT NULL DEFAULT 'website',
    access_token_hash TEXT,
    payment_status TEXT NOT NULL DEFAULT 'unpaid',
    payment_method TEXT NOT NULL DEFAULT '',
    paid_amount    INTEGER NOT NULL DEFAULT 0,
    paid_at        TEXT,
    refund_amount  INTEGER NOT NULL DEFAULT 0,
    cancelled_at   TEXT,
    cancel_reason  TEXT NOT NULL DEFAULT '',
    checked_in_at  TEXT,
    checked_out_at TEXT,
    notes          TEXT NOT NULL DEFAULT '',
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );

CREATE TABLE webhook_endpoints (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL UNIQUE,
      url        TEXT NOT NULL,
      secret     TEXT NOT NULL,
      events     TEXT NOT NULL DEFAULT 'booking.confirmed,booking.paid,booking.cancelled,booking.checked_in,booking.checked_out',
      active     INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      last_used_at TEXT
    );

CREATE TABLE webhook_deliveries (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      endpoint_id INTEGER NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
      event       TEXT NOT NULL,
      payload     TEXT NOT NULL,
      status_code INTEGER,
      success     INTEGER NOT NULL DEFAULT 0,
      error       TEXT NOT NULL DEFAULT '',
      delivered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

CREATE INDEX idx_activity_target ON activity_log(target);

CREATE INDEX idx_bookings_room_dates ON bookings(room_id, status, check_in_date, check_out_date);

CREATE INDEX idx_rooms_hotel ON rooms(hotel_id);

-- Pembatasan percobaan login lintas instance Workers
CREATE TABLE IF NOT EXISTS login_attempts (
 key TEXT PRIMARY KEY,
 count INTEGER NOT NULL,
 until INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS booking_partner_interests (
  booking_id TEXT PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE,
  choices_json TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Additive journal for the Hotel -> Transport Contract 0.2 draft.
-- No guest PII or partner token is duplicated in this journal.
CREATE TABLE IF NOT EXISTS booking_interop_groups (
  id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  external_ref TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL DEFAULT 'transport' CHECK(provider='transport'),
  offer_id TEXT NOT NULL,
  hold_id TEXT UNIQUE,
  hold_expiry TEXT,
  hotel_booking_id TEXT UNIQUE REFERENCES bookings(id),
  state TEXT NOT NULL CHECK(state IN ('HOLD_PENDING','HOLD_CREATED','HOTEL_PENDING','RELEASE_PENDING','RELEASED','HOLD_FAILED','VEHICLE_CONFIRMATION_PENDING','RESERVED','PARTIAL')),
  voucher_json TEXT,
  provider_state TEXT,
  error_code TEXT,
  lease_owner TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_booking_interop_state ON booking_interop_groups(state,updated_at);
-- Incoming room reservations are independent of the outbound rental journal.
CREATE TABLE IF NOT EXISTS lodging_holds (
  id TEXT PRIMARY KEY,
  partner_id INTEGER NOT NULL REFERENCES api_clients(id),
  idempotency_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  external_ref TEXT NOT NULL,
  offer_id TEXT NOT NULL,
  hotel_id TEXT NOT NULL REFERENCES hotels(id),
  room_id TEXT NOT NULL REFERENCES rooms(id),
  check_in_date TEXT NOT NULL,
  check_out_date TEXT NOT NULL CHECK (check_out_date > check_in_date),
  total_price INTEGER NOT NULL CHECK (total_price >= 0),
  state TEXT NOT NULL CHECK (state IN ('awaiting_payment','reserved','cancelled','expired')),
  expires_at INTEGER NOT NULL,
  booking_id TEXT NOT NULL UNIQUE,
  customer_name TEXT,
  customer_phone TEXT,
  UNIQUE(partner_id,idempotency_key),
  UNIQUE(partner_id,external_ref)
);
CREATE INDEX IF NOT EXISTS idx_lodging_inventory ON lodging_holds(room_id,state,check_in_date,check_out_date);
CREATE INDEX IF NOT EXISTS idx_lodging_expiry ON lodging_holds(state,expires_at);
CREATE VIEW IF NOT EXISTS room_inventory_commitments AS
SELECT room_id, check_in_date, check_out_date FROM bookings WHERE status IN ('confirmed','checked_in')
UNION ALL
SELECT room_id, check_in_date, check_out_date FROM lodging_holds
WHERE state='awaiting_payment' AND expires_at > CAST((julianday('now')-2440587.5)*86400000 AS INTEGER);

-- Additive consumer journal, one independent ticket selection per hotel booking.
CREATE TABLE IF NOT EXISTS booking_wisata_checkout (
 booking_id TEXT PRIMARY KEY REFERENCES bookings(id),
 request_hash TEXT NOT NULL,
 selection_json TEXT NOT NULL,
 offer_id TEXT NOT NULL,
 external_ref TEXT NOT NULL UNIQUE,
 hold_id TEXT UNIQUE,
 state TEXT NOT NULL CHECK(state IN ('HOLD_PENDING','HELD','CONFIRM_PENDING','RELEASE_PENDING','PAID','FAILED')),
 provider_state TEXT,
 voucher_json TEXT,
 lease_owner TEXT,
 lease_until INTEGER NOT NULL DEFAULT 0
);

-- Transactional booking notifications; no guest data or access credential is copied.
CREATE TABLE IF NOT EXISTS booking_event_outbox (
 sequence INTEGER PRIMARY KEY AUTOINCREMENT,
 event_type TEXT NOT NULL, resource_id TEXT NOT NULL, visit_date TEXT NOT NULL,
 end_date TEXT NOT NULL, quantity INTEGER NOT NULL, status TEXT NOT NULL,
 previous_date TEXT, previous_status TEXT, payment_state TEXT NOT NULL, occurred_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS booking_event_insert_v1 AFTER INSERT ON bookings BEGIN
 INSERT INTO booking_event_outbox(event_type,resource_id,visit_date,end_date,quantity,status,payment_state,occurred_at)
 VALUES('booking.created',NEW.room_id,NEW.check_in_date,NEW.check_out_date,1,NEW.status,NEW.payment_status,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS booking_event_update_v1 AFTER UPDATE ON bookings
WHEN OLD.status IS NOT NEW.status OR OLD.check_in_date IS NOT NEW.check_in_date OR OLD.check_out_date IS NOT NEW.check_out_date
 OR OLD.room_id IS NOT NEW.room_id OR OLD.payment_status IS NOT NEW.payment_status
BEGIN
 INSERT INTO booking_event_outbox(event_type,resource_id,visit_date,end_date,quantity,status,previous_date,previous_status,payment_state,occurred_at)
 VALUES('booking.changed',NEW.room_id,NEW.check_in_date,NEW.check_out_date,1,NEW.status,OLD.check_in_date,OLD.status,NEW.payment_status,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

CREATE TABLE IF NOT EXISTS booking_event_inbox (
 scope TEXT NOT NULL, provider TEXT NOT NULL, sequence INTEGER NOT NULL, payload TEXT NOT NULL,
 received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(scope,provider,sequence)
);

-- Additive receipt for incoming partner simulated payment.
CREATE TABLE IF NOT EXISTS lodging_simulated_payments (
 hold_id TEXT PRIMARY KEY REFERENCES lodging_holds(id),
 reference TEXT NOT NULL,
 amount INTEGER NOT NULL CHECK(amount>=0),
 confirm_key TEXT NOT NULL,
 created_at TEXT NOT NULL
);

-- Origin basket journal; independent of incoming lodging holds and legacy add-ons.
CREATE TABLE IF NOT EXISTS hotel_origin_orders (
 booking_id TEXT PRIMARY KEY REFERENCES bookings(id), fingerprint TEXT NOT NULL,
 state TEXT NOT NULL, payment_state TEXT NOT NULL DEFAULT 'unpaid', reference TEXT NOT NULL UNIQUE,
 method TEXT NOT NULL, room_total INTEGER NOT NULL, total INTEGER NOT NULL,
 owner TEXT, updated_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS hotel_origin_items (
 booking_id TEXT NOT NULL REFERENCES hotel_origin_orders(booking_id), item_id TEXT NOT NULL,
 provider TEXT NOT NULL, offer_id TEXT NOT NULL, resource_id TEXT NOT NULL,
 start_date TEXT NOT NULL, end_date TEXT NOT NULL, quantity INTEGER NOT NULL,
 amount INTEGER NOT NULL, state TEXT NOT NULL, hold_id TEXT, expires_at TEXT,
 voucher TEXT, error_code TEXT, PRIMARY KEY(booking_id,item_id)
);


-- Separate catalogue invalidation stream; booking feed cursors are unchanged.
CREATE TABLE IF NOT EXISTS catalog_event_outbox (
 sequence INTEGER PRIMARY KEY AUTOINCREMENT, event_type TEXT NOT NULL,
 resource_id TEXT NOT NULL, price_changed INTEGER NOT NULL,
 capacity_changed INTEGER NOT NULL, occurred_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS catalog_room_insert_v1 AFTER INSERT ON rooms  BEGIN
 INSERT INTO catalog_event_outbox(event_type,resource_id,price_changed,capacity_changed,occurred_at)
 VALUES('catalog.created',NEW.id,1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS catalog_room_update_v1 AFTER UPDATE ON rooms WHEN OLD.hotel_id IS NOT NEW.hotel_id OR OLD.room_type IS NOT NEW.room_type OR OLD.price_per_night IS NOT NEW.price_per_night OR OLD.capacity IS NOT NEW.capacity OR OLD.total_units IS NOT NEW.total_units OR OLD.description IS NOT NEW.description OR OLD.facilities IS NOT NEW.facilities OR OLD.image_url IS NOT NEW.image_url OR OLD.size_m2 IS NOT NEW.size_m2 OR OLD.bed_type IS NOT NEW.bed_type BEGIN
 INSERT INTO catalog_event_outbox(event_type,resource_id,price_changed,capacity_changed,occurred_at)
 VALUES('catalog.changed',NEW.id,(OLD.price_per_night IS NOT NEW.price_per_night),(OLD.capacity IS NOT NEW.capacity OR OLD.total_units IS NOT NEW.total_units),strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS catalog_room_delete_v1 AFTER DELETE ON rooms  BEGIN
 INSERT INTO catalog_event_outbox(event_type,resource_id,price_changed,capacity_changed,occurred_at)
 VALUES('catalog.deleted',OLD.id,1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS catalog_hotel_update_v1 AFTER UPDATE ON hotels
WHEN OLD.name IS NOT NEW.name OR OLD.address IS NOT NEW.address OR OLD.city IS NOT NEW.city OR OLD.rating IS NOT NEW.rating OR OLD.description IS NOT NEW.description OR OLD.image_url IS NOT NEW.image_url OR OLD.area IS NOT NEW.area
BEGIN
 INSERT INTO catalog_event_outbox(event_type,resource_id,price_changed,capacity_changed,occurred_at)
 SELECT 'catalog.changed',id,0,0,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM rooms WHERE hotel_id=NEW.id;
END;

CREATE TABLE IF NOT EXISTS catalog_event_inbox (
 scope TEXT NOT NULL, provider TEXT NOT NULL, sequence INTEGER NOT NULL,
 payload TEXT NOT NULL, received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(scope,provider,sequence)
);
CREATE TRIGGER IF NOT EXISTS catalog_inbox_immutable_v1 BEFORE UPDATE OF payload ON catalog_event_inbox
WHEN OLD.payload IS NOT NEW.payload BEGIN
 SELECT RAISE(ABORT,'Conflicting catalogue replay');
END;

-- Local simulated refunds of verified unallocated, unfulfilled origin lines only.
CREATE TABLE IF NOT EXISTS hotel_origin_refunds (
 booking_id TEXT NOT NULL REFERENCES hotel_origin_orders(booking_id),
 item_id TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>=0),
 reference TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(booking_id,item_id),
 FOREIGN KEY(booking_id,item_id) REFERENCES hotel_origin_items(booking_id,item_id)
);
CREATE TRIGGER IF NOT EXISTS hotel_origin_refund_guard_v1 BEFORE INSERT ON hotel_origin_refunds
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM hotel_origin_orders o JOIN hotel_origin_items i ON i.booking_id=o.booking_id
 WHERE o.booking_id=NEW.booking_id AND i.item_id=NEW.item_id AND o.payment_state='paid' AND o.owner IS NOT NULL
 AND o.state='REFUND_VERIFYING' AND i.state='CONFIRM_FAILED' AND i.hold_id IS NOT NULL AND i.amount=NEW.amount)
 THEN RAISE(ABORT,'Refund prerequisites changed') END;
END;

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

-- Durable scheduler state, scoped per partner and environment.
CREATE TABLE IF NOT EXISTS booking_event_sync_state (
 scope TEXT NOT NULL, provider TEXT NOT NULL,
 failures INTEGER NOT NULL DEFAULT 0, next_attempt_ms INTEGER NOT NULL DEFAULT 0,
 lease_id TEXT, last_attempt_ms INTEGER, last_success_ms INTEGER,
 sync_state TEXT NOT NULL DEFAULT 'lagging' CHECK(sync_state IN ('current','lagging','failed')),
 PRIMARY KEY(scope,provider)
);

-- Separate candidate stream: do not replace legacy cursor or advertise until cutover.
CREATE TABLE IF NOT EXISTS canonical_booking_event_outbox (
 sequence INTEGER PRIMARY KEY AUTOINCREMENT,
 event_type TEXT NOT NULL CHECK(event_type IN ('booking.created','booking.changed')),
 resource_id TEXT NOT NULL, visit_date TEXT NOT NULL, end_date TEXT,
 quantity INTEGER NOT NULL CHECK(quantity>0),
 status TEXT NOT NULL CHECK(status IN ('awaiting_payment','reserved','released','expired','cancelled')),
 previous_status TEXT CHECK(previous_status IN ('awaiting_payment','reserved','released','expired','cancelled')),
 previous_date TEXT,
 payment_state TEXT CHECK(payment_state IN ('unpaid','paid','failed','refunded','partially_refunded','not_applicable')),
 occurred_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS canonical_hold_insert_v1 AFTER INSERT ON lodging_holds
WHEN NEW.state='awaiting_payment' BEGIN
 INSERT INTO canonical_booking_event_outbox(event_type,resource_id,visit_date,end_date,quantity,status,previous_status,payment_state,occurred_at) VALUES('booking.created',NEW.room_id,NEW.check_in_date,NEW.check_out_date,1,'awaiting_payment',NULL,'unpaid',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS canonical_hold_change_v1 AFTER UPDATE OF state ON lodging_holds
WHEN OLD.state='awaiting_payment' AND NEW.state IN ('reserved','cancelled','expired') BEGIN
 INSERT INTO canonical_booking_event_outbox(event_type,resource_id,visit_date,end_date,quantity,status,previous_status,payment_state,occurred_at) VALUES('booking.changed',NEW.room_id,NEW.check_in_date,NEW.check_out_date,1,CASE WHEN NEW.state='cancelled' THEN 'released' ELSE NEW.state END,'awaiting_payment','unpaid',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS canonical_provider_cancel_v1 AFTER INSERT ON lodging_cancellations BEGIN
 INSERT INTO canonical_booking_event_outbox(event_type,resource_id,visit_date,end_date,quantity,status,previous_status,payment_state,occurred_at)
 SELECT 'booking.changed',h.room_id,h.check_in_date,h.check_out_date,1,'cancelled','reserved',NEW.payment_state,strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM lodging_holds h WHERE h.id=NEW.hold_id;
END;
CREATE TRIGGER IF NOT EXISTS canonical_direct_booking_insert_v1 AFTER INSERT ON bookings
WHEN NOT EXISTS(SELECT 1 FROM lodging_holds WHERE booking_id=NEW.id) BEGIN
 INSERT INTO canonical_booking_event_outbox(event_type,resource_id,visit_date,end_date,quantity,status,previous_status,payment_state,occurred_at) VALUES('booking.created',NEW.room_id,NEW.check_in_date,NEW.check_out_date,1,CASE WHEN NEW.status='cancelled' THEN 'cancelled' ELSE 'reserved' END,NULL,CASE WHEN NEW.payment_status IN ('unpaid','paid','failed','refunded','partially_refunded','not_applicable') THEN NEW.payment_status ELSE NULL END,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS canonical_booking_change_v1 AFTER UPDATE ON bookings
WHEN (OLD.status IS NOT NEW.status OR OLD.check_in_date IS NOT NEW.check_in_date OR OLD.check_out_date IS NOT NEW.check_out_date OR OLD.room_id IS NOT NEW.room_id OR OLD.payment_status IS NOT NEW.payment_status)
 AND NOT EXISTS(SELECT 1 FROM lodging_holds h JOIN lodging_cancellations c ON c.hold_id=h.id WHERE h.booking_id=NEW.id)
BEGIN
 INSERT INTO canonical_booking_event_outbox(event_type,resource_id,visit_date,end_date,quantity,status,previous_status,payment_state,occurred_at,previous_date)
 VALUES('booking.changed',NEW.room_id,NEW.check_in_date,NEW.check_out_date,1,CASE WHEN NEW.status='cancelled' THEN 'cancelled' ELSE 'reserved' END,CASE WHEN OLD.status='cancelled' THEN 'cancelled' ELSE 'reserved' END,CASE WHEN NEW.payment_status IN ('unpaid','paid','failed','refunded','partially_refunded','not_applicable') THEN NEW.payment_status ELSE NULL END,strftime('%Y-%m-%dT%H:%M:%fZ','now'),OLD.check_in_date);
END;


CREATE TABLE IF NOT EXISTS hotel_origin_cancellations (
 booking_id TEXT NOT NULL, item_id TEXT NOT NULL,
 cancel_key TEXT NOT NULL UNIQUE, reference TEXT NOT NULL UNIQUE,
 state TEXT NOT NULL CHECK(state IN ('requested','pending_confirmation','done','rejected','manual_required')),
 armed INTEGER NOT NULL DEFAULT 0, owner TEXT, lease_until INTEGER NOT NULL DEFAULT 0,
 refund_amount INTEGER CHECK(refund_amount IS NULL OR refund_amount>=0), payment_state TEXT, error_code TEXT,
 PRIMARY KEY(booking_id,item_id), FOREIGN KEY(booking_id,item_id) REFERENCES hotel_origin_items(booking_id,item_id)
);

CREATE TABLE IF NOT EXISTS hotel_origin_primary_cancellations (
 booking_id TEXT PRIMARY KEY REFERENCES hotel_origin_orders(booking_id), reference TEXT NOT NULL UNIQUE,
 state TEXT NOT NULL CHECK(state IN ('requested','done','manual_required')),
 refund_amount INTEGER CHECK(refund_amount IS NULL OR refund_amount>=0),payment_state TEXT,error_code TEXT
);
CREATE TRIGGER IF NOT EXISTS hotel_origin_primary_cancel_v1 BEFORE UPDATE OF state ON hotel_origin_primary_cancellations
WHEN OLD.state<>'done' AND NEW.state='done' BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM bookings b JOIN hotel_origin_orders o ON o.booking_id=b.id
 WHERE b.id=NEW.booking_id AND b.source='website' AND b.status='confirmed' AND b.payment_status='paid'
 AND b.paid_amount=o.room_total AND b.total_price=o.room_total AND o.payment_state='paid' AND o.state='CONFIRMED' AND o.owner IS NULL
 AND b.check_out_date>date('now','+7 hours') AND NEW.refund_amount=CAST(ROUND(b.paid_amount * CASE WHEN julianday(b.check_in_date)-julianday(date('now','+7 hours'))>=3 THEN 1.0 WHEN b.check_in_date>date('now','+7 hours') THEN 0.5 ELSE 0 END) AS INTEGER))
 OR NOT EXISTS(SELECT 1 FROM hotel_origin_items WHERE booking_id=NEW.booking_id)
 OR EXISTS(SELECT 1 FROM hotel_origin_items i LEFT JOIN hotel_origin_cancellations c ON c.booking_id=i.booking_id AND c.item_id=i.item_id
 WHERE i.booking_id=NEW.booking_id AND (i.state<>'CONFIRMED' OR c.state IS NOT 'done'))
 THEN RAISE(ABORT,'Primary cancellation prerequisites changed') END;
 UPDATE bookings SET status='cancelled',cancelled_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),cancel_reason='customer_request',refund_amount=NEW.refund_amount,payment_status=NEW.payment_state WHERE id=NEW.booking_id;
END;

CREATE TABLE IF NOT EXISTS hotel_origin_recovery (
 booking_id TEXT PRIMARY KEY REFERENCES hotel_origin_orders(booking_id),
 started_ms INTEGER NOT NULL, deadline_ms INTEGER NOT NULL, next_attempt_ms INTEGER NOT NULL,
 lease_id TEXT, lease_until_ms INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done','manual_required'))
);
CREATE INDEX IF NOT EXISTS hotel_origin_recovery_due ON hotel_origin_recovery(state,next_attempt_ms);
CREATE TRIGGER IF NOT EXISTS hotel_origin_recovery_start_v1 AFTER UPDATE OF payment_state ON hotel_origin_orders
WHEN OLD.payment_state='unpaid' AND NEW.payment_state='paid' BEGIN
 INSERT INTO hotel_origin_recovery(booking_id,started_ms,deadline_ms,next_attempt_ms)
 VALUES(NEW.booking_id,NEW.updated_ms,NEW.updated_ms+1800000,NEW.updated_ms+120000) ON CONFLICT(booking_id) DO NOTHING;
END;

-- Preserve unpaid on new cancellations without rewriting historical replay.
CREATE TABLE IF NOT EXISTS lodging_cancel_wire (
 hold_id TEXT PRIMARY KEY REFERENCES lodging_cancellations(hold_id),
 payment_state TEXT NOT NULL CHECK(payment_state='unpaid')
);
CREATE TRIGGER IF NOT EXISTS lodging_cancel_wire_v1 AFTER INSERT ON lodging_cancellations
WHEN NEW.payment_state='not_applicable' BEGIN
 INSERT INTO lodging_cancel_wire(hold_id,payment_state) VALUES(NEW.hold_id,'unpaid');
END;

CREATE TABLE IF NOT EXISTS interop_log (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, correlation_id TEXT, trace_id TEXT, event_id TEXT,
 transaction_id TEXT, request_id TEXT, source TEXT NOT NULL,target TEXT NOT NULL,direction TEXT NOT NULL,
 operation TEXT NOT NULL,contract_version TEXT NOT NULL,http_status INTEGER,business_status TEXT,
 latency_ms INTEGER,retry_count INTEGER NOT NULL,error_code TEXT,before_json TEXT,after_json TEXT,
 receiver_action TEXT,created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS interop_log_correlation ON interop_log(correlation_id,seq);
CREATE INDEX IF NOT EXISTS interop_log_created ON interop_log(created_at);

-- Review retries may only supersede unpaid, fully compensated attempts.
CREATE TABLE IF NOT EXISTS hotel_origin_review_history (
 booking_id TEXT NOT NULL, prior_reference TEXT PRIMARY KEY, new_reference TEXT NOT NULL UNIQUE,
 order_snapshot TEXT NOT NULL, item_snapshot TEXT NOT NULL, price_snapshot TEXT NOT NULL, created_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS hotel_origin_review_history_booking ON hotel_origin_review_history(booking_id);
CREATE TABLE IF NOT EXISTS hotel_origin_review_prices (
 booking_id TEXT NOT NULL,item_id TEXT NOT NULL,observed_total INTEGER NOT NULL CHECK(observed_total>=0),
 PRIMARY KEY(booking_id,item_id)
);

CREATE TABLE IF NOT EXISTS hotel_origin_primary_cancellations (
 booking_id TEXT PRIMARY KEY REFERENCES hotel_origin_orders(booking_id), reference TEXT NOT NULL UNIQUE,
 state TEXT NOT NULL CHECK(state IN ('requested','done','manual_required')),
 refund_amount INTEGER CHECK(refund_amount IS NULL OR refund_amount>=0),payment_state TEXT,error_code TEXT
);
DROP TRIGGER IF EXISTS hotel_origin_primary_cancel_v1;
CREATE TRIGGER IF NOT EXISTS hotel_origin_primary_cancel_v2 BEFORE UPDATE OF state ON hotel_origin_primary_cancellations
WHEN OLD.state<>'done' AND NEW.state='done' BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM bookings b JOIN hotel_origin_orders o ON o.booking_id=b.id
 WHERE b.id=NEW.booking_id AND b.source='website' AND b.status='confirmed' AND b.payment_status='paid'
 AND b.paid_amount=o.room_total AND b.total_price=o.room_total AND o.payment_state='paid' AND o.state IN ('CONFIRMED','PARTIAL') AND o.owner IS NULL
 AND b.check_out_date>date('now','+7 hours') AND NEW.refund_amount=CAST(ROUND(b.paid_amount * CASE WHEN julianday(b.check_in_date)-julianday(date('now','+7 hours'))>=3 THEN 1.0 WHEN b.check_in_date>date('now','+7 hours') THEN 0.5 ELSE 0 END) AS INTEGER))
 OR EXISTS(SELECT 1 FROM hotel_origin_items i LEFT JOIN hotel_origin_cancellations c ON c.booking_id=i.booking_id AND c.item_id=i.item_id
 WHERE i.booking_id=NEW.booking_id AND NOT ((i.state='CONFIRMED' AND c.state IS 'done') OR (i.state='CONFIRM_FAILED' AND EXISTS(SELECT 1 FROM hotel_origin_refunds f WHERE f.booking_id=i.booking_id AND f.item_id=i.item_id AND f.amount=i.amount))))
 THEN RAISE(ABORT,'Primary cancellation prerequisites changed') END;
 UPDATE bookings SET status='cancelled',cancelled_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),cancel_reason='customer_request',refund_amount=NEW.refund_amount,payment_status=NEW.payment_state WHERE id=NEW.booking_id;
END;

-- One paid transition owns both the local room receipt and gross basket receipt.
CREATE TRIGGER IF NOT EXISTS hotel_origin_pay_v1 BEFORE UPDATE OF payment_state ON hotel_origin_orders
WHEN OLD.payment_state='unpaid' AND NEW.payment_state='paid' BEGIN
 SELECT CASE WHEN NEW.state<>'PAID_CONFIRMING' OR OLD.state<>'PREPARING' OR NEW.owner IS NULL OR NEW.owner IS NOT OLD.owner
 OR NOT EXISTS(SELECT 1 FROM bookings b WHERE b.id=NEW.booking_id AND b.source='website' AND b.status='confirmed' AND b.payment_status='unpaid' AND b.total_price=NEW.room_total)
 OR NEW.total<>NEW.room_total+COALESCE((SELECT SUM(amount) FROM hotel_origin_items WHERE booking_id=NEW.booking_id),0)
 OR (NOT EXISTS(SELECT 1 FROM hotel_origin_items WHERE booking_id=NEW.booking_id) AND NOT EXISTS(SELECT 1 FROM hotel_origin_review_history WHERE booking_id=NEW.booking_id AND new_reference=NEW.reference))
 OR EXISTS(SELECT 1 FROM hotel_origin_items WHERE booking_id=NEW.booking_id AND (state<>'HELD' OR hold_id IS NULL OR expires_at IS NULL OR julianday(expires_at) IS NULL OR julianday(expires_at)<=julianday('now','+30 seconds')))
 THEN RAISE(ABORT,'Origin payment prerequisites changed') END;
 UPDATE bookings SET payment_status='paid',payment_method=NEW.method,paid_amount=total_price,paid_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.booking_id;
END;

-- Staging-only diagnostics. No event payload, PII, secret or raw exception.
CREATE TABLE IF NOT EXISTS booking_event_staging_diagnostics (provider TEXT PRIMARY KEY CHECK(provider IN ('transport','wisata')), attempt_ms INTEGER NOT NULL, code TEXT NOT NULL CHECK(length(code)<=64));
