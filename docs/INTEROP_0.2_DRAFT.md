# Contract 0.2 — Hotel consumer draft (25 November 2026)

Source: PR Jogja Stay.md from the team's ZIP. The referenced master file 01_KONTRAK_INTEROP_0.2.md was not supplied or found in the inspected repositories. Wire fields in this branch are provisional, aligned with JogjaTrans draft PR #15. No claim of approved contract or production deployment.

## Business scope
- One vehicle selected in context of a room stay. User may book room only.
- Hotel consumes capabilities/offers/hold/confirm/release/GET from Transport directly; no dependency on JogjaTrip.
- Explicit consent, unchecked by default. Only name and phone go to Transport; no email, destination or itinerary required.
- Offer price remains simulated, payment stays separate. Reserved rental does not guarantee staff assignment.
- Durable D1 journal links one externalRef, stable operation keys, hold, hotel booking and minimal voucher. Hotel failure triggers release and GET verification; ambiguous confirm preserves hotel and reconciles via GET. No automatic rollback after confirmation.
- Legacy interest routes and history stay intact; when a rental is attached, UI does not show an additional vehicle deep link for that booking.
- Unknown checkout uses same key/payload on retry in the current modal; crash/reload recovery beyond that modal and operational handling of unresolved holds require staging validation.

## Deployment gates
Apply db/migrations/002_interop_groups.sql additively; do not reset/seed existing DB. TRANSPORT_INTEROP_ENABLED must remain false/unset until the exact shared contract is approved and staging succeeds. Set TRANSPORT_PARTNER_TOKEN only via a secure Worker secret, matching provider Hotel secret; never commit credentials. Verify capabilities, offer shape, consent, room/hold/confirm, failures, replay, and persistence. Cross-provider staging uses synthetic data only. Tests in this branch run mocks and local DB, not production transactions. Existing Cloudflare CI credentials for Hotel may still require owner configuration; do not reuse production for staging.

## Dependencies outside this PR
Transport provider PR #15; Wisata durable database and provider hold contract; Hotel provider role if Itinerary needs hold-all across three providers; Itinerary generic client/Saga. Full bundling and post-confirm compensation are not delivered by this consumer PR. 
