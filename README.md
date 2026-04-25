# Time-Off Microservice

Production-minded NestJS starter for a time-off service that keeps local reservation integrity while reconciling with an external HCM system.

## Highlights

- NestJS + TypeORM + SQLite
- Local reservations with optimistic concurrency
- Request lifecycle states: `PENDING`, `APPROVED`, `SYNCED`, `RETRYING`, `REJECTED`, `CANCELLED`, `FAILED`
- Balance sync states: `HEALTHY`, `STALE`, `RECONCILING`, `CONFLICT`, `MANUAL_REVIEW`
- Realtime `fresh=true` reads with HCM fallback behavior
- Batch reconciliation with `sourceTimestamp` ordering guarantees
- Idempotency, retries, dead-letter handling, audit log, and balance ledger

## Run

```bash
npm install
npm run start:dev
```

The service stores local state in `timeoff.sqlite` by default.

## Test

```bash
npm test
npm run test:cov
```

## API Overview

- `POST /time-off/request`
- `POST /time-off/approve`
- `POST /time-off/reject`
- `GET /balance`
- `POST /hcm-sync/batch`

Mutating endpoints require `Idempotency-Key`.

## Notes

- The bundled mock HCM client defaults to a 20 day balance for unknown employee/location pairs.
- For the assessment, authentication is intentionally omitted and `actorId` values are accepted from request payloads.
