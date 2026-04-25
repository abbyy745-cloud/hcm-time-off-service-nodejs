# Technical Requirement Document

## Overview

This service manages employee time-off requests while preserving local balance integrity and synchronizing with an external HCM system that remains the source of truth for confirmed balances.

## Problem Statement

The application must provide fast employee and manager workflows without assuming that the HCM is always available, perfectly ordered, or free of independent balance changes. The design must guard against overspending, duplicate requests, partial failures, and stale data.

## System Requirements

- Handle create, approve, and reject workflows for time-off requests.
- Track balances per `employeeId + locationId`.
- Support realtime HCM reads and writes.
- Support full-snapshot batch reconciliation.
- Preserve correctness under retries, duplicates, out-of-order snapshots, and transient HCM failures.

## Core Challenges

- Concurrent requests can race on the same balance.
- HCM can change balances independently.
- Realtime writes can partially fail.
- Batch sync can arrive out of order.
- Duplicate client retries must not create duplicate side effects.
- Local and HCM balance views can diverge temporarily.

## Architecture Design

The service uses four modules:

- `time-off` manages request lifecycle and business validation.
- `balance` manages local snapshots, reservations, freshness reads, and reconciliation.
- `hcm-sync` encapsulates HCM integration, batch sync, retry processing, and dead-letter handling.
- `common` provides idempotency, audit, logging, alerts, retry calculation, and shared enums.

## Data Models

### Employee

- `externalEmployeeId`
- `defaultLocationId`
- `timezone`

### Balance

- `employeeId`
- `locationId`
- `hcmBalanceDays`
- `reservedDays`
- `syncState`
- `version`
- `lastSyncedAt`
- `lastAppliedSourceTimestamp`
- `reconciliationAttempts`

### TimeOffRequest

- `employeeId`
- `locationId`
- `startDate`
- `endDate`
- `days`
- `status`
- `idempotencyKey`
- `hcmCorrelationId`
- `retryCount`
- `failureReason`

### Supporting Records

- `IdempotencyRecord`
- `OutboxEvent`
- `BalanceTransaction`
- `AuditLog`

## API Design

### POST /time-off/request

Headers:

- `Idempotency-Key: <uuid>`

Request:

```json
{
  "employeeId": "emp-100",
  "locationId": "dubai",
  "startDate": "2026-05-01",
  "endDate": "2026-05-03",
  "days": 3,
  "timezone": "Asia/Dubai"
}
```

Response:

```json
{
  "requestId": "uuid",
  "status": "PENDING",
  "balance": {
    "hcmBalanceDays": 20,
    "reservedDays": 3,
    "effectiveAvailableDays": 17
  }
}
```

### POST /time-off/approve

Request:

```json
{
  "requestId": "uuid",
  "approverId": "mgr-42"
}
```

### POST /time-off/reject

Request:

```json
{
  "requestId": "uuid",
  "approverId": "mgr-42",
  "reason": "Coverage required"
}
```

### GET /balance

Query:

- `employeeId`
- `locationId`
- `fresh=true|false`

### POST /hcm-sync/batch

Request:

```json
{
  "sourceTimestamp": "2026-04-24T08:00:00.000Z",
  "balances": [
    {
      "employeeId": "emp-100",
      "locationId": "dubai",
      "balanceDays": 18
    }
  ]
}
```

## Sync Strategy

### Realtime API Sync

- Create request uses a local reservation under transaction and optimistic locking.
- Approval attempts a realtime HCM write.
- Successful HCM writes finalize the request as `SYNCED`.
- Transient failures move the request to `RETRYING`.
- Terminal HCM business failures move the request to `REJECTED` and release the reservation.

### Batch Reconciliation

- Batch payloads are full snapshots.
- Each snapshot includes `sourceTimestamp`.
- The service ignores any snapshot where `sourceTimestamp <= lastAppliedSourceTimestamp`.
- Incoming HCM base balances are merged with local reservations.

### Conflict Resolution

- If `hcmBalanceDays - reservedDays < 0`, mark the balance `CONFLICT`.
- Block new requests while conflicting.
- Re-fetch from HCM and reapply local reservations.
- If three reconciliation attempts still fail, move the balance to `MANUAL_REVIEW` and alert an operator.

## Error Handling and Resilience

- Transient HCM failures are retried with exponential backoff and jitter.
- Retries are capped at five attempts.
- Exhausted retries create dead-letter entries and alerts.
- Structured logs include request, employee, location, and HCM correlation identifiers.

## Idempotency Strategy

- All mutating endpoints require `Idempotency-Key`.
- Scope is `endpoint + actorId + requestHash`.
- Replays with the same key and same request return the original status and response body.
- Reuse of the same key with a different request body returns `409`.
- Keys expire after 24 hours and are removed by cron.

## Consistency Model

The service uses hybrid consistency:

- Local reservations are strongly consistent inside the local database transaction.
- HCM confirmation is eventually consistent through realtime attempts plus retries.
- Batch reconciliation repairs drift and independent HCM updates.

## Alternative Approaches and Trade-offs

- Strict synchronous dual-write was rejected because there is no distributed transaction and availability would degrade sharply during HCM issues.
- Fully local eventual consistency was rejected because managers would approve against data that could drift too far from HCM truth.
- SQLite is acceptable for the assessment because the service uses short transactions and optimistic updates, but PostgreSQL is the intended production scale path.

## Assumptions

- Balances are measured in decimal days.
- Batch sync is a full snapshot, not a delta stream.
- Authentication is out of scope.
- Manual review is represented by persisted state, logs, and alert hooks rather than an operator UI.
