# API Reference

Base URL: `http://localhost:3000/api`. All request/response money fields are in
**rupees**; the server converts to/from integer paise internally.

Errors use a consistent shape:

```json
{ "error": "WITHDRAWAL_COOLDOWN", "message": "…", "retryAfterMs": 84455000 }
```

| Code | HTTP | Meaning |
|------|------|---------|
| `VALIDATION` | 400 | Bad input |
| `NOT_FOUND` | 404 | Unknown user/sale/withdrawal |
| `SALE_ALREADY_RECONCILED` | 409 | Sale is already terminal |
| `WITHDRAWAL_ALREADY_SETTLED` | 409 | Withdrawal is already terminal |
| `INSUFFICIENT_BALANCE` | 422 | Amount exceeds balance / nothing to withdraw |
| `WITHDRAWAL_COOLDOWN` | 429 | Within the 24h window (includes `retryAfterMs`) |

---

## Sales

### `POST /sales`
Create a pending sale (creates the user/brand if new).

```bash
curl -X POST localhost:3000/api/sales -H 'content-type: application/json' \
  -d '{"userId":"john_doe","brand":"brand_1","earning":40}'
```
```json
{ "id":"sale_…","userId":"john_doe","brand":"brand_1","status":"pending","earning":40 }
```

### `GET /users/:userId/sales`
List all sales for a user.

---

## Advance payout job

### `POST /jobs/advance-payout`
Pay 10% to every eligible pending sale. Idempotent. Body `{ "userId": "…" }` is
optional (omit to run for all users).

```json
{ "paidCount":3, "skipped":0, "totalPaid":12,
  "paid":[{"saleId":"sale_…","userId":"john_doe","amount":4}] }
```

---

## Reconciliation

### `POST /sales/:saleId/reconcile`
Body `{ "status": "approved" | "rejected" }`.

```json
{ "saleId":"sale_…","status":"approved","earning":40,"advancePaid":4,"finalAdjustment":36 }
```

### `POST /reconcile`
Batch: body `{ "updates": [ { "saleId":"…","status":"approved" }, … ] }`.

---

## Balance & account

### `GET /users/:userId/balance`
```json
{ "userId":"john_doe", "withdrawableBalance":68 }
```

### `GET /users/:userId/account`
Full account: `withdrawableBalance`, `sales[]`, `ledger[]`, `withdrawals[]`.

---

## Withdrawals

### `POST /users/:userId/withdrawals`
Body `{ "amount": 68 }` — omit `amount` to withdraw the entire balance.
Enforces the 24h cooldown and balance check, and reserves the funds atomically.

```json
{ "id":"wd_…","userId":"john_doe","amount":68,"status":"initiated" }
```

### `POST /withdrawals/:withdrawalId/settle`
Gateway/webhook callback reporting the payout outcome.
Body `{ "status": "success" | "failed" | "cancelled" | "rejected" }`.
A non-success outcome credits the amount back (failed-payout recovery).

```json
{ "withdrawalId":"wd_…", "status":"failed", "reversed":true }
```

---

## Typical end-to-end flow

```bash
# 1. create sales → 2. run advance job → 3. reconcile →
# 4. check balance → 5. withdraw → 6. settle (success or failed)
```

See [`scripts/seed-demo.js`](../scripts/seed-demo.js) for a runnable walkthrough.
