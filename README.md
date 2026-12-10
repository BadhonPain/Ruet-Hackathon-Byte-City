# BYTE CITY — Night Watch

Stateful rule-engine backend for the BYTE CITY "Night Watch" hackathon.

A single Node.js/Express service exposes `GET /health` and `POST /decide`, keeps
isolated state per `session_id`, evaluates the live English ruleset for every
money-out event, maintains balances/holds/freezes/history, and handles
out-of-order delivery, duplicates, validation failures, and analyst verdicts.

## Endpoints

| Method | Path      | Purpose |
| ------ | --------- | ------- |
| GET    | `/health` | Liveness check. Always `200 {"status":"ok"}`. |
| POST   | `/decide` | Receives one event envelope and returns its decision. |

`GET /` is a harmless starter placeholder and is not used by the grader.

## Run locally

```bash
npm install
npm start
```

The service listens on `process.env.PORT || 5000`.

Verify:

```bash
curl http://localhost:5000/health
# {"status":"ok"}
```

## Deploy on Render

- **Service type:** Web Service
- **Build command:** `npm install`
- **Start command:** `npm start`
- **Environment:** set `PORT` only if Render does not inject it (Render does).
- No database or persistent disk is required. State is in-memory per process,
  so run a single instance for a given evaluation window.

`.env` is intentionally not committed. `DB_USER` / `DB_PASSWORD` from the
starter template are unused and must never be exposed.

## Behaviour implemented

- Per-session sequencing (`seq` 1..N), buffering of out-of-order events, and
  gap recovery after `config.gap_timeout_ms`.
- Exact duplicate (`seq` + identical payload) returns the stored response;
  changed payload on a known `seq` returns `409 PAYLOAD_MISMATCH`.
- Late events after the night moved past their slot return `409 STALE_SEQ`.
- `400` validation errors (`MALFORMED_JSON`, `MISSING_FIELD`, `INVALID_FIELD`,
  `UNKNOWN_TYPE`, `UNKNOWN_ACCOUNT`, `UNKNOWN_SESSION`) do not consume a seq.
- `422 COMPILATION_FAILED` consumes the seq and preserves the previous ruleset.
- Pipeline: money-in credit → frozen account → funds → live rules → hold
  capacity → freeze → apply/store.
- Balances, HOLD reservations, freezes, hold capacity by Dhaka hour, INTERNAL
  transfers, analyst FRAUD/LEGIT verdicts, and confirmed-fraud payees.
- Rule compiler for the official keyword table, operators, `all`/`any`/`not`,
  priorities, ties by id, `enabled`, `stop`, freeze and outcome wording.
- All built-in facts, event-field facts, and features (counts, sums, maxima,
  distinct keys, "minutes since", memo/method facts) with the documented
  windows, key sharing, include-current rules, and missing-value behaviour.

## Ambiguities and limitations

- **Decision precedence (official clarification):** when several enabled rules
  match, the strictest decision wins: `DECLINE > HOLD > APPROVE`. Evaluation
  remains in priority/id order. A matching `stop` rule still halts evaluation, so
  later rules are not considered. Any matched DECLINE rule with `freeze` freezes
  the account when the final decision is DECLINE.
- `reason_codes` contains only the reasons of matched rules whose decision equals
  the winning decision, in evaluation order. One reason is kept per matched
  winning-decision rule; duplicates are retained because neither the problem
  statement nor the official clarification authorizes deduplication. Reasons
  from lower decisions are excluded. With no matches it is the default rule's
  reason. System pipeline responses use the documented single code
  (`ACCOUNT_FROZEN`, `INSUFFICIENT_FUNDS`, `HOLD_CAPACITY_EXCEEDED`, `NONE`).
- Duplicate delivery identity is `session_id` + `seq` + payload with
  `received_at` ignored. A re-delivery that differs only in `received_at`
  returns the originally stored response and has no additional money effect.
- Rule text is natural English, so coverage depends on the phrasing conventions
  in the Rule Language document. Text that cannot be turned into a condition and
  outcome now fails compilation with `422 COMPILATION_FAILED`. A rule that
  deliberately names an undefined keyword with an explicit value is still valid
  and reads that keyword as a missing fact, as the Rule Language requires.
- A verdict whose `ref_seq` is still in the future is accepted with no effect,
  per Problem Statement §10.4.
- State is in-memory and is not shared across processes or restarts.

## Verified

- `node --check index.js` passes.
- Parser battery: 82/82 keyword/field cases and 7/7 structural cases.
- API/validation/ledger suite: 60/60.
- Rule/engine suite: 10/10 (valid text, undefined-keyword text, unparseable text,
  HTTP `422 COMPILATION_FAILED`, all three decision-precedence pairs, mixed
  decisions, reason filtering, `stop`, and duplicate deliveries with different
  `received_at`).
- Night 0 replay: all 7 deliveries match the official expected responses.
- Feature-value and card-keyed-missing checks pass.
- `GET /health` returns `200 {"status":"ok"}`.
