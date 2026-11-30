# FLAGS.md — PM preflight inventory (draft)

Baseline `a7a7ce47a39326fa04a8fc7a19bf89a1d7cbdd2d`. Contract 0.3 [PR #43](https://github.com/Sapexxx/jogjatrip-itinerary/pull/43) was merged on 30 November 2026; final contract head [`2b6e8f2`](https://github.com/Sapexxx/jogjatrip-itinerary/commit/2b6e8f2f830761bbcf41d06a920dc1f538a052c1). Merge is not authorization to activate. This records source-code defaults, not deployed settings. Authorized repository operator owns each flag; activation requires PM release gates and staging acceptance. No settings or credentials changed. New features default off; preserve legacy 0.2 operations.

| Flag or gate | Observed default | Proposed activation condition | Disable |
| --- | --- | --- | --- |
| `LODGING_INTEROP_ENABLED` | Off unless exact true | Signing key, isolated D1 and provider checker pass | Set false after draining |
| `LODGING_SIMULATED_PAYMENT_ENABLED` | Off unless exact true | Payment checker pass; simulation only | Set false after draining |
| `HOTEL_ORIGIN_CHECKOUT_ENABLED` | Off unless exact true | Both staging peers, multiline checkout and recovery pass | Set false after draining |
| `TRANSPORT_INTEROP_ENABLED` | Off unless exact true | Staging transport origin and token validated | Set false |
| `TRANSPORT_SIMULATED_PAYMENT_ENABLED` | Off unless exact true | Transport supports simulated payment; checkout tests pass | Set false after draining |
| `WISATA_INTEROP_CHECKOUT_ENABLED` | Off unless exact true | Staging Wisata origin, token and payment validated | Set false after draining |
| `CATALOG_EVENT_SYNC_ENABLED` | Off unless exact true | Reader credentials and inbox/cursor tests | Set false |
| `BOOKING_EVENT_SCOPE / BOOKING_EVENT_TRANSPORT_TOKEN / BOOKING_EVENT_WISATA_TOKEN` | Off without valid scope and credentials; requires BOOKING_EVENT_SYNC_ENABLED | Staging peers, duplicate/cursor/backoff tests | Stop scheduler and remove outbound reader credentials |
| `BOOKING_EVENT_FEED_KEYS` | Off without reader credentials | Separate reader credentials and event schema tests | Revoke dedicated reader credentials |
| `WEBHOOKS_ENABLED` | Automatic dispatch off unless exact string true (patched in preflight) | Review destination/privacy before enabling | Set false or unset; explicit authenticated admin test remains a separate action |

| `BOOKING_EVENT_SYNC_ENABLED` | Off unless exact true | Scope and separate peer reader tokens; cursor and backoff tests | Stop new pulls; preserve inbox and cursor |
| `BOOKING_EVENT_CANONICAL_ENABLED` | Off unless exact true | Canonical mapping approved; all transitions and reader acceptance proven | Restore legacy projection; preserve outbox |
| `INTEROP_CANCEL_ENABLED` | Off unless exact true | Provider policy, durable cancellation journal, GET/replay proof, consumer compatibility | Disable new cancellations; preserve GET and replay |
| `HOTEL_ORIGIN_CANCEL_ENABLED` | Off unless exact true | Paid-line identity, provider cancellation proof and settlement tests | Stop new cancellation requests after draining |
| `HOTEL_ORIGIN_RECOVERY_ENABLED` | Off unless exact true | Valid staging/production scope, scheduler, 2-minute cadence and 30-minute escalation evidence | Drain/reconcile outstanding orders before disabling |
| `HOTEL_ORIGIN_REVIEW_RETRY_ENABLED` / `INTEROP_CORRELATION_ENABLED` | Off unless both exact true for review retry | Stable order/line IDs, consent, retry and price change tests | Disable new retry attempts after draining |
| `INTEROP_LOG_ENABLED` / `INTEROP_LOG_READ_TOKEN` | Logging off unless exact true; staff read requires separate token | Retention, redaction, scoped access and pagination tests | Disable new logging only after preserving required evidence; revoke read token if necessary |

## Pending

Reconcile with the approved canonical template. Explicit opt-in gates for booking sync and cancellation are now implemented; verify scope, dependencies and rollback in staging. Test missing/false/true values, credential separation, and safe drain/reconciliation before activation. Never turn off recovery for outstanding transactions. Verify staging settings without printing secrets. Production remains unchanged. This inventory does not complete the PM flag implementation task.

## Release gate

Owner of each gate: repository/deployment operator; production activation requires owner and PM authorization per the merged contract. Verify actual staging and production settings independently (do not log secret values). Preserve legacy 0.2 wire and advertise 0.3.0 only after all four consumers are compatible in production. No flag is changed by this documentation; staging acceptance and activation remain open.

## Scheduler candidate

Wrangler declares `*/2 * * * *` in this feature branch. No deployment has been performed. Booking-event sync and origin recovery remain independently opt-in and scope-gated. Verify isolated D1 bindings, scheduler invocation, cursor/backoff, recovery and actual lag in staging; existing production settings must not be changed until release gates pass. `bookingEvents` is advertised only with canonical projection explicitly enabled, separate valid reader credentials and readable canonical and legacy journals; contract advertisement remains 0.2.0.
