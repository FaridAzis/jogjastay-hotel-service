# FLAGS.md — PM preflight inventory (draft)

Baseline `a7a7ce47a39326fa04a8fc7a19bf89a1d7cbdd2d`. Contract 0.3 [PR #43](https://github.com/Sapexxx/jogjatrip-itinerary/pull/43) remains unmerged. This records source-code defaults, not deployed settings. Authorized repository operator owns each flag; activation requires PM release gates and staging acceptance. No settings or credentials changed. New features default off; preserve legacy 0.2 operations.

| Flag or gate | Observed default | Proposed activation condition | Disable |
| --- | --- | --- | --- |
| `LODGING_INTEROP_ENABLED` | Off unless exact true | Signing key, isolated D1 and provider checker pass | Set false after draining |
| `LODGING_SIMULATED_PAYMENT_ENABLED` | Off unless exact true | Payment checker pass; simulation only | Set false after draining |
| `HOTEL_ORIGIN_CHECKOUT_ENABLED` | Off unless exact true | Both staging peers, multiline checkout and recovery pass | Set false after draining |
| `TRANSPORT_INTEROP_ENABLED` | Off unless exact true | Staging transport origin and token validated | Set false |
| `TRANSPORT_SIMULATED_PAYMENT_ENABLED` | Off unless exact true | Transport supports simulated payment; checkout tests pass | Set false after draining |
| `WISATA_INTEROP_CHECKOUT_ENABLED` | Off unless exact true | Staging Wisata origin, token and payment validated | Set false after draining |
| `CATALOG_EVENT_SYNC_ENABLED` | Off unless exact true | Reader credentials and inbox/cursor tests | Set false |
| `BOOKING_EVENT_SCOPE / BOOKING_EVENT_TRANSPORT_TOKEN / BOOKING_EVENT_WISATA_TOKEN` | Off without valid scope and credentials; independent booking-sync flag absent | Staging peers, duplicate/cursor/backoff tests | Stop scheduler and remove outbound reader credentials |
| `BOOKING_EVENT_FEED_KEYS` | Off without reader credentials | Separate reader credentials and event schema tests | Revoke dedicated reader credentials |
| `WEBHOOKS_ENABLED` | Automatic dispatch off unless exact string true (patched in preflight) | Review destination/privacy before enabling | Set false or unset; explicit authenticated admin test remains a separate action |

## Pending

Reconcile with the approved canonical template. Add explicit opt-in gates for new booking-feed scheduling and cancellation where absent. Test missing/false/true values, credential separation, and safe drain/reconciliation before activation. Never turn off recovery for outstanding transactions. Verify staging settings without printing secrets. Production remains unchanged. This inventory does not complete the PM flag implementation task.
