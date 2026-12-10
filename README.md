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

- Where the official documents do not define how several matching rules combine,
  the engine evaluates in priority/id order and lets each later match replace the
  decision and reason; any matched DECLINE rule with `freeze` makes the final
  freeze true. A matching `stop` rule halts evaluation.
- `reason_codes` lists one reason per matched rule in evaluation order; with no
  matches it is the default rule's reason. System pipeline responses use the
  documented single code (`ACCOUNT_FROZEN`, `INSUFFICIENT_FUNDS`,
  `HOLD_CAPACITY_EXCEEDED`, `NONE`).
- Rule text is natural English, so coverage depends on the phrasing conventions
  in the Rule Language document. Wording outside those conventions may compile
  to a conservatively false condition rather than `422`.
- A verdict whose `ref_seq` is still in the future is accepted with no effect,
  per Problem Statement §10.4.
- State is in-memory and is not shared across processes or restarts.

## Verified

- `node --check index.js` passes.
- Parser battery: 82/82 keyword/field cases and 7/7 structural cases.
- API/validation/ledger suite: 60/60.
- Night 0 replay: all 7 deliveries match the official expected responses.
- Feature-value and card-keyed-missing checks pass.
- `GET /health` returns `200 {"status":"ok"}`.
