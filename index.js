import express from 'express'
import cors from 'cors'
import 'dotenv/config'

const app = express()
const port = process.env.PORT || 5000

app.use(cors())
app.use(express.json({ limit: '2mb' }))

/* ==========================================================================
 * Constants and small helpers
 * ========================================================================== */

const EVENT_TYPES = new Set([
  'ANALYST_VERDICT', 'BENEFICIARY_ADD', 'BILL_PAY', 'CARD_TXN',
  'DEVICE_CHANGE', 'LOGIN', 'MFS_CASHOUT', 'PASSWORD_RESET',
  'REMITTANCE_IN', 'RULES_UPDATE', 'SALARY_CREDIT', 'SESSION_END',
  'SESSION_START', 'SIM_SWAP', 'TRANSFER'
])

const MONEY_IN_TYPES = new Set(['SALARY_CREDIT', 'REMITTANCE_IN'])
const MONEY_OUT_TYPES = new Set(['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'])
const OUTGOING_TYPES = new Set(['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'])
const TRANSFER_OR_CASH_TYPES = new Set(['TRANSFER', 'MFS_CASHOUT'])

const SEGMENTS = new Set(['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL'])
const AGE_BANDS = new Set(['18-25', '26-35', '36-45', '46-59', '60+'])
const RAILS = new Set(['NPSB', 'BEFTN', 'RTGS', 'INTERNAL'])
const ENTRY_MODES = new Set(['ONLINE', 'POS'])
const VERDICTS = new Set(['FRAUD', 'LEGIT'])
const DECISIONS = new Set(['APPROVE', 'HOLD', 'DECLINE'])
const DECISION_SEVERITY = { APPROVE: 0, HOLD: 1, DECLINE: 2 }
const REASONS = new Set([
  'ACCOUNT_TAKEOVER', 'MULE_ACTIVITY', 'SOCIAL_ENGINEERING_SCAM',
  'CARD_TESTING', 'DORMANT_REACTIVATION', 'NONE'
])

const TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function own(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function isInteger(value) {
  return typeof value === 'number' && Number.isInteger(value)
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0
}

function hasValue(obj, key) {
  return own(obj, key) && obj[key] !== null && obj[key] !== undefined
}

function deepEqual(a, b) {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false
    }
    return true
  }
  if (a && b && typeof a === 'object') {
    const ka = Object.keys(a)
    const kb = Object.keys(b)
    if (ka.length !== kb.length) return false
    for (const key of ka) {
      if (!own(b, key) || !deepEqual(a[key], b[key])) return false
    }
    return true
  }
  return false
}

function payloadWithoutReceivedAt(body) {
  const copy = { ...body }
  delete copy.received_at
  return copy
}

function sameDeliveryPayload(a, b) {
  return deepEqual(payloadWithoutReceivedAt(a), payloadWithoutReceivedAt(b))
}

function parseBangladeshTimestamp(value) {
  if (typeof value !== 'string') return null
  const match = TS_RE.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  if (hour > 23 || minute > 59 || second > 59) return null
  const wall = Date.UTC(year, month - 1, day, hour, minute, second)
  const check = new Date(wall)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) return null
  return wall - 6 * 60 * 60 * 1000
}

function parseCalendarDate(value) {
  if (typeof value !== 'string') return null
  const match = DATE_RE.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const wall = Date.UTC(year, month - 1, day)
  const check = new Date(wall)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) return null
  return wall
}

function dhakaHour(ms) {
  return new Date(ms + 6 * 60 * 60 * 1000).getUTCHours()
}

function dhakaDateMs(ms) {
  const d = new Date(ms + 6 * 60 * 60 * 1000)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}

function wholeMinutesBetween(laterMs, earlierMs) {
  return Math.floor((laterMs - earlierMs) / 60000)
}

function fail(status, error) {
  return { ok: false, status, error }
}

function ok(value = {}) {
  return { ok: true, ...value }
}

function absentOrMissing(body, key) {
  return !own(body, key) || body[key] === null || body[key] === undefined
}

function checkStringField(body, key) {
  if (absentOrMissing(body, key)) return fail(400, 'MISSING_FIELD')
  if (typeof body[key] !== 'string') return fail(400, 'INVALID_FIELD')
  return null
}

function checkNonEmptyStringField(body, key) {
  if (absentOrMissing(body, key)) return fail(400, 'MISSING_FIELD')
  if (!isNonEmptyString(body[key])) return fail(400, 'INVALID_FIELD')
  return null
}

function checkIntegerField(body, key, { min = null } = {}) {
  if (absentOrMissing(body, key)) return fail(400, 'MISSING_FIELD')
  if (!isInteger(body[key])) return fail(400, 'INVALID_FIELD')
  if (min !== null && body[key] < min) return fail(400, 'INVALID_FIELD')
  return null
}

function checkEnumField(body, key, allowed) {
  if (absentOrMissing(body, key)) return fail(400, 'MISSING_FIELD')
  if (typeof body[key] !== 'string' || !allowed.has(body[key])) return fail(400, 'INVALID_FIELD')
  return null
}

function checkBooleanField(body, key) {
  if (absentOrMissing(body, key)) return fail(400, 'MISSING_FIELD')
  if (typeof body[key] !== 'boolean') return fail(400, 'INVALID_FIELD')
  return null
}

function ackBody() {
  return {
    decision: 'ACK',
    reason_codes: ['NONE'],
    matched_rules: [],
    actions: []
  }
}

function errorBody(code) {
  return { error: code }
}

/* ==========================================================================
 * Request validation
 * ========================================================================== */

function validateEnvelope(body) {
  if (!isObject(body)) return fail(400, 'MALFORMED_JSON')

  const missing = checkNonEmptyStringField(body, 'session_id')
  if (missing) return missing

  const seqCheck = checkIntegerField(body, 'seq', { min: 1 })
  if (seqCheck) return seqCheck

  if (absentOrMissing(body, 'type')) return fail(400, 'MISSING_FIELD')
  if (typeof body.type !== 'string') return fail(400, 'INVALID_FIELD')
  if (!EVENT_TYPES.has(body.type)) return fail(400, 'UNKNOWN_TYPE')

  const tsCheck = checkStringField(body, 'ts')
  if (tsCheck) return tsCheck
  const tsMs = parseBangladeshTimestamp(body.ts)
  if (tsMs === null) return fail(400, 'INVALID_FIELD')

  const receivedCheck = checkStringField(body, 'received_at')
  if (receivedCheck) return receivedCheck
  const receivedMs = parseBangladeshTimestamp(body.received_at)
  if (receivedMs === null) return fail(400, 'INVALID_FIELD')
  if (receivedMs < tsMs) return fail(400, 'INVALID_FIELD')

  return ok({ seq: body.seq, type: body.type, tsMs, receivedMs })
}

function validateCustomer(customer) {
  if (customer === undefined || customer === null) return fail(400, 'MISSING_FIELD')
  if (!isObject(customer)) return fail(400, 'INVALID_FIELD')

  let result = checkNonEmptyStringField(customer, 'id')
  if (result) return result
  result = checkEnumField(customer, 'segment', SEGMENTS)
  if (result) return result
  result = checkEnumField(customer, 'age_band', AGE_BANDS)
  if (result) return result
  result = checkIntegerField(customer, 'account_age_days', { min: 0 })
  if (result) return result
  result = checkIntegerField(customer, 'last_active_days', { min: 0 })
  if (result) return result
  result = checkIntegerField(customer, 'avg_monthly_out', { min: 0 })
  if (result) return result
  result = checkNonEmptyStringField(customer, 'home_geo')
  if (result) return result

  return null
}

function validateCounterparty(counterparty) {
  if (counterparty === undefined || counterparty === null) return fail(400, 'MISSING_FIELD')
  if (!isObject(counterparty)) return fail(400, 'INVALID_FIELD')

  let result = checkNonEmptyStringField(counterparty, 'account_id')
  if (result) return result
  result = checkNonEmptyStringField(counterparty, 'bank')
  if (result) return result
  result = checkNonEmptyStringField(counterparty, 'name')
  if (result) return result

  if (!own(counterparty, 'first_seen')) return fail(400, 'MISSING_FIELD')
  if (counterparty.first_seen !== null) {
    if (typeof counterparty.first_seen !== 'string') return fail(400, 'INVALID_FIELD')
    if (parseCalendarDate(counterparty.first_seen) === null) return fail(400, 'INVALID_FIELD')
  }
  return null
}

function validateBeneficiary(beneficiary) {
  if (beneficiary === undefined || beneficiary === null) return fail(400, 'MISSING_FIELD')
  if (!isObject(beneficiary)) return fail(400, 'INVALID_FIELD')
  let result = checkNonEmptyStringField(beneficiary, 'account_id')
  if (result) return result
  result = checkNonEmptyStringField(beneficiary, 'bank')
  if (result) return result
  result = checkNonEmptyStringField(beneficiary, 'name')
  if (result) return result
  return null
}

function validateMerchant(merchant) {
  if (merchant === undefined || merchant === null) return fail(400, 'MISSING_FIELD')
  if (!isObject(merchant)) return fail(400, 'INVALID_FIELD')
  let result = checkNonEmptyStringField(merchant, 'id')
  if (result) return result
  result = checkNonEmptyStringField(merchant, 'category')
  if (result) return result
  result = checkNonEmptyStringField(merchant, 'country')
  if (result) return result
  return null
}

function validateOptionalMemo(body) {
  if (!own(body, 'memo') || body.memo === null || body.memo === undefined) return null
  if (typeof body.memo !== 'string') return fail(400, 'INVALID_FIELD')
  return null
}

function validateRulesetShape(ruleset) {
  if (ruleset === undefined || ruleset === null) return fail(400, 'MISSING_FIELD')
  if (!isObject(ruleset)) return fail(400, 'INVALID_FIELD')

  if (absentOrMissing(ruleset, 'version')) return fail(400, 'MISSING_FIELD')
  if (typeof ruleset.version !== 'string') return fail(400, 'INVALID_FIELD')

  if (absentOrMissing(ruleset, 'default')) return fail(400, 'MISSING_FIELD')
  if (!isObject(ruleset.default)) return fail(400, 'INVALID_FIELD')
  if (!DECISIONS.has(ruleset.default.decision)) return fail(400, 'INVALID_FIELD')
  if (!REASONS.has(ruleset.default.reason)) return fail(400, 'INVALID_FIELD')

  if (absentOrMissing(ruleset, 'rules')) return fail(400, 'MISSING_FIELD')
  if (!Array.isArray(ruleset.rules)) return fail(400, 'INVALID_FIELD')

  const ids = new Set()
  for (const rule of ruleset.rules) {
    if (!isObject(rule)) return fail(400, 'INVALID_FIELD')
    if (!isNonEmptyString(rule.id)) return fail(400, 'INVALID_FIELD')
    if (ids.has(rule.id)) return fail(400, 'INVALID_FIELD')
    ids.add(rule.id)
    if (!isInteger(rule.priority)) return fail(400, 'INVALID_FIELD')
    if (typeof rule.enabled !== 'boolean') return fail(400, 'INVALID_FIELD')
    if (typeof rule.text !== 'string') return fail(400, 'INVALID_FIELD')
  }

  return null
}

function validateSessionConfig(config) {
  if (config === undefined || config === null) return fail(400, 'MISSING_FIELD')
  if (!isObject(config)) return fail(400, 'INVALID_FIELD')

  let result = checkStringField(config, 'night_start')
  if (result) return result
  if (parseBangladeshTimestamp(config.night_start) === null) return fail(400, 'INVALID_FIELD')
  result = checkStringField(config, 'night_end')
  if (result) return result
  if (parseBangladeshTimestamp(config.night_end) === null) return fail(400, 'INVALID_FIELD')
  if (parseBangladeshTimestamp(config.night_end) <= parseBangladeshTimestamp(config.night_start)) {
    return fail(400, 'INVALID_FIELD')
  }

  result = checkIntegerField(config, 'hold_capacity_per_hour', { min: 0 })
  if (result) return result
  result = checkIntegerField(config, 'gap_timeout_ms', { min: 0 })
  if (result) return result

  if (absentOrMissing(config, 'accounts')) return fail(400, 'MISSING_FIELD')
  if (!Array.isArray(config.accounts) || config.accounts.length === 0) return fail(400, 'INVALID_FIELD')

  const accountIds = new Set()
  for (const account of config.accounts) {
    if (!isObject(account)) return fail(400, 'INVALID_FIELD')
    if (!isNonEmptyString(account.account_id)) return fail(400, 'INVALID_FIELD')
    if (accountIds.has(account.account_id)) return fail(400, 'INVALID_FIELD')
    accountIds.add(account.account_id)
    if (!isNonEmptyString(account.customer_id)) return fail(400, 'INVALID_FIELD')
    if (!isInteger(account.balance)) return fail(400, 'INVALID_FIELD')
  }

  result = validateRulesetShape(config.rules)
  if (result) return result

  return null
}

function validateTypeFields(body, type) {
  switch (type) {
    case 'SESSION_START': {
      const configResult = validateSessionConfig(body.config)
      if (configResult) return configResult
      return null
    }
    case 'RULES_UPDATE': {
      const rulesResult = validateRulesetShape(body.rules)
      if (rulesResult) return rulesResult
      return null
    }
    case 'SESSION_END':
      return null
    case 'ANALYST_VERDICT': {
      let result = checkIntegerField(body, 'ref_seq', { min: 1 })
      if (result) return result
      result = checkEnumField(body, 'verdict', VERDICTS)
      if (result) return result
      return null
    }
    case 'BENEFICIARY_ADD': {
      let result = validateCustomer(body.customer)
      if (result) return result
      result = validateBeneficiary(body.beneficiary)
      if (result) return result
      return null
    }
    case 'BILL_PAY': {
      let result = validateCustomer(body.customer)
      if (result) return result
      result = checkNonEmptyStringField(body, 'account_id')
      if (result) return result
      result = checkIntegerField(body, 'amount', { min: 1 })
      if (result) return result
      result = checkNonEmptyStringField(body, 'biller_category')
      if (result) return result
      return null
    }
    case 'CARD_TXN': {
      let result = validateCustomer(body.customer)
      if (result) return result
      result = checkNonEmptyStringField(body, 'account_id')
      if (result) return result
      result = checkIntegerField(body, 'amount', { min: 1 })
      if (result) return result
      result = checkNonEmptyStringField(body, 'card_id')
      if (result) return result
      result = validateMerchant(body.merchant)
      if (result) return result
      result = checkEnumField(body, 'entry_mode', ENTRY_MODES)
      if (result) return result
      return null
    }
    case 'DEVICE_CHANGE': {
      let result = validateCustomer(body.customer)
      if (result) return result
      result = checkNonEmptyStringField(body, 'old_device_id')
      if (result) return result
      result = checkNonEmptyStringField(body, 'new_device_id')
      if (result) return result
      return null
    }
    case 'LOGIN': {
      let result = validateCustomer(body.customer)
      if (result) return result
      result = checkNonEmptyStringField(body, 'device_id')
      if (result) return result
      result = checkNonEmptyStringField(body, 'geo')
      if (result) return result
      result = checkBooleanField(body, 'success')
      if (result) return result
      return null
    }
    case 'MFS_CASHOUT': {
      let result = validateCustomer(body.customer)
      if (result) return result
      result = checkNonEmptyStringField(body, 'account_id')
      if (result) return result
      result = checkIntegerField(body, 'amount', { min: 1 })
      if (result) return result
      result = checkNonEmptyStringField(body, 'agent_id')
      if (result) return result
      result = checkNonEmptyStringField(body, 'geo')
      if (result) return result
      result = validateOptionalMemo(body)
      if (result) return result
      return null
    }
    case 'PASSWORD_RESET': {
      let result = validateCustomer(body.customer)
      if (result) return result
      result = checkNonEmptyStringField(body, 'device_id')
      if (result) return result
      result = checkNonEmptyStringField(body, 'method')
      if (result) return result
      return null
    }
    case 'REMITTANCE_IN': {
      let result = validateCustomer(body.customer)
      if (result) return result
      result = checkNonEmptyStringField(body, 'account_id')
      if (result) return result
      result = checkIntegerField(body, 'amount', { min: 1 })
      if (result) return result
      result = checkNonEmptyStringField(body, 'source_country')
      if (result) return result
      return null
    }
    case 'SALARY_CREDIT': {
      let result = validateCustomer(body.customer)
      if (result) return result
      result = checkNonEmptyStringField(body, 'account_id')
      if (result) return result
      result = checkIntegerField(body, 'amount', { min: 1 })
      if (result) return result
      result = checkNonEmptyStringField(body, 'source')
      if (result) return result
      return null
    }
    case 'SIM_SWAP': {
      const result = validateCustomer(body.customer)
      if (result) return result
      return null
    }
    case 'TRANSFER': {
      let result = validateCustomer(body.customer)
      if (result) return result
      result = checkNonEmptyStringField(body, 'account_id')
      if (result) return result
      result = checkIntegerField(body, 'amount', { min: 1 })
      if (result) return result
      result = checkEnumField(body, 'rail', RAILS)
      if (result) return result
      result = checkNonEmptyStringField(body, 'device_id')
      if (result) return result
      result = checkNonEmptyStringField(body, 'geo')
      if (result) return result
      result = validateCounterparty(body.counterparty)
      if (result) return result
      result = validateOptionalMemo(body)
      if (result) return result
      return null
    }
    default:
      return null
  }
}

/* ==========================================================================
 * Spoken-English rule compiler
 * ========================================================================== */

const FACT_NAMES = new Set([
  'account.balance', 'txn.hour', 'txn.geo_is_home', 'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new', 'counterparty.first_seen_days',
  'counterparty.confirmed_fraud', 'counterparty.mins_since_beneficiary_add',
  'f.agents_90m', 'f.bills_20m', 'f.card_30m', 'f.card_cnt_5m',
  'f.card_count_10m', 'f.card_max_120m', 'f.card_max_30m', 'f.card_txn_15m',
  'f.cash_count_60m', 'f.cash_max_45m', 'f.cashouts_10m', 'f.cp_senders_30m',
  'f.cust_amt_60m', 'f.dev_big_60m', 'f.dev_fail_30m', 'f.dev_people_60m',
  'f.devices_60m', 'f.failed_25m', 'f.failed_logins_20m',
  'f.failed_logins_30m', 'f.failed_logins_45m', 'f.failed_logins_60m',
  'f.last_memo', 'f.last_out_memo', 'f.last_reset_method',
  'f.mins_since_device_change', 'f.mins_since_fail', 'f.mins_since_login',
  'f.mins_since_out', 'f.mins_since_reset', 'f.mins_since_sim_swap',
  'f.new_device', 'f.out_cnt_60m', 'f.out_count_10m', 'f.out_count_15m',
  'f.out_count_20m', 'f.out_count_25m', 'f.out_count_30m',
  'f.out_new_sum_90m', 'f.out_sum_15m', 'f.out_sum_30m', 'f.out_sum_30m_inc',
  'f.out_sum_60m', 'f.out_sum_90m', 'f.payers_60m', 'f.senders_15m',
  'f.senders_to_cp_60m', 'f.small_card_10m', 'f.tr_max_60m'
])

function maskDoubleQuoted(text) {
  let result = ''
  let inQuote = false
  for (const ch of text) {
    if (ch === '"' || ch === '\u201c' || ch === '\u201d') {
      inQuote = !inQuote
      result += ' '
    } else {
      result += inQuote ? ' ' : ch
    }
  }
  return result
}

function extractQuotedStrings(text) {
  const values = []
  const re = /["\u201c]([^"\u201d]*)["\u201d]/g
  let match
  while ((match = re.exec(text)) !== null) values.push(match[1])
  return values
}

// The masked copy blanks quoted values to spaces, so a regex that ends with
// `\s*` can swallow the first value. Anchor list parsing at the colon when
// one exists; otherwise fall back to the end of the marker match.
function listStartAfter(masked, match) {
  const within = masked.slice(match.index, match.index + match[0].length)
  const colon = within.lastIndexOf(':')
  return colon >= 0 ? match.index + colon + 1 : match.index + match[0].length
}

function cleanWhitespace(text) {
  return text.replace(/\s+/g, ' ').trim()
}

function stripEdgePunctuation(text) {
  return text
    .replace(/^[\s,;:.!?]+/, '')
    .replace(/[\s,;:.!?]+$/, '')
    .trim()
}

function stripLeadingFillers(raw) {
  let text = stripEdgePunctuation(raw)
  let changed = true
  while (changed) {
    changed = false
    const before = text
    text = text
      .replace(/^(?:if|when|whenever|on condition that|in case|provided that|given that)\b\s*/i, '')
      .replace(/^(?:and|also|plus|additionally|furthermore|moreover)\b\s*/i, '')
      .replace(/^(?:on top of (?:both of those|that|this)|both of those|both of them|in addition)\b\s*/i, '')
      .replace(/^(?:the condition that|the following condition that)\b\s*/i, '')
      .replace(/^(?:that)\b\s*/i, '')
      .trim()
    if (text !== before) changed = true
  }
  return text
}

function splitTopLevel(raw, { commas = true, and = true, or = false } = {}) {
  const masked = maskDoubleQuoted(raw)
  const parts = []
  let depth = 0
  let start = 0
  let i = 0
  const isWord = (ch) => /[a-z0-9_]/i.test(ch)

  const push = (end) => {
    const part = raw.slice(start, end)
    if (cleanWhitespace(part)) parts.push(part)
  }

  while (i < masked.length) {
    const ch = masked[i]
    if (ch === '(' || ch === '[' || ch === '{') depth++
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1)

    if (depth === 0) {
      if (commas && (ch === ',' || ch === ';')) {
        push(i)
        i++
        // Absorb a following "and"/"or" so it does not become its own chunk.
        const rest = masked.slice(i)
        const connector = /^\s*(?:and|or)\s+/i.exec(rest)
        if (connector) i += connector[0].length
        start = i
        continue
      }
      if (and && ch === ' ') {
        const rest = masked.slice(i)
        const m = /^\s+and\s+/i.exec(rest)
        if (m) {
          push(i)
          i += m[0].length
          start = i
          continue
        }
      }
      if (or && ch === ' ') {
        const rest = masked.slice(i)
        const m = /^\s+or\s+/i.exec(rest)
        if (m) {
          const after = masked.slice(i + m[0].length, i + m[0].length + 12).toLowerCase()
          if (!/^(?:more|less|fewer|greater|higher|lower|equal|above|below)\b/.test(after)) {
            push(i)
            i += m[0].length
            start = i
            continue
          }
        }
      }
    }
    i++
  }
  push(raw.length)
  return parts.map((p) => stripLeadingFillers(p)).filter((p) => p.length > 0)
}

function protectListPhrases(text) {
  const store = []
  let out = text
  const patterns = [
    /transfers?,\s*MFS cash-?outs?,\s*card payments?,?\s*(?:or|and)\s*bill payments?/gi,
    /transfers?\s+or\s+MFS cash-?outs?/gi,
    /transfers?\s+or\s+logins?/gi,
    /transfers?,?\s*(?:or|and)\s*logins?/gi,
    /transfers?,?\s*(?:or|and)\s*MFS cash-?outs?/gi,
    /transfers?,?\s*(?:or|and)\s*card payments?/gi,
    /transfers?,?\s*(?:or|and)\s*bill payments?/gi,
    /MFS cash-?outs?,?\s*(?:or|and)\s*card payments?/gi,
    /card payments?,?\s*(?:or|and)\s*bill payments?/gi
  ]
  for (const pattern of patterns) {
    out = out.replace(pattern, (match) => {
      const token = `\u0001L${store.length}\u0001`
      store.push(match)
      return token
    })
  }
  return { text: out, store }
}

function restoreListPhrases(text, store) {
  let out = text
  for (let i = 0; i < store.length; i++) {
    out = out.split(`\u0001L${i}\u0001`).join(store[i])
  }
  return out
}

function detectStop(text) {
  const c = maskDoubleQuoted(text).toLowerCase()
  if (/don'?t check any further rules?|do not check any further rules?|don'?t check further|stop checking|stop evaluating|no further rules/.test(c)) return true
  return false
}

function cleanStopPhrases(text) {
  return text
    .replace(/\b(?:and\s+)?(?:once that matches,?\s*)?(?:don'?t|do not|dont)\s+check any further rules\b[.,]?/gi, '')
    .replace(/\b(?:once that matches,?\s*)/gi, '')
    .replace(/\b(?:and\s+)?keep checking (?:the rest|further|on)\b[.,]?/gi, '')
    .replace(/\b(?:and\s+)?continue checking(?: the rest)?\b[.,]?/gi, '')
    .trim()
}

function decisionFromWord(word) {
  const w = word.toLowerCase()
  if (/^approv/.test(w)) return 'APPROVE'
  if (/^hold/.test(w)) return 'HOLD'
  if (/^declin/.test(w)) return 'DECLINE'
  return null
}

function extractOutcome(text) {
  const masked = maskDoubleQuoted(text)
  const lower = masked.toLowerCase()
  const re = /\b(approve|approves|approving|hold|holds|holding|decline|declines|declining)\b/g
  const matches = []
  let m
  while ((m = re.exec(lower)) !== null) matches.push({ index: m.index, end: m.index + m[0].length, word: m[0] })
  if (matches.length === 0) return null

  let chosen = matches[0]
  const thenIndex = lower.lastIndexOf(' then ')
  if (thenIndex >= 0) {
    const afterThen = matches.find((x) => x.index > thenIndex)
    if (afterThen) chosen = afterThen
  }

  const before = text.slice(0, chosen.index)
  const startsWithDecision = /^[\s,;:.!?]*(?:approve|hold|decline)/i.test(text)

  if (startsWithDecision) {
    const rest = masked.slice(chosen.end)
    const sepRe = /\b(?:when|whenever|if|on condition that)\b/i
    const sep = sepRe.exec(rest)
    if (sep) {
      const sepStart = chosen.end + sep.index
      return {
        decision: decisionFromWord(chosen.word),
        condition: text.slice(sepStart + sep[0].length),
        outcome: text.slice(chosen.index, sepStart)
      }
    }
    return {
      decision: decisionFromWord(chosen.word),
      condition: '',
      outcome: text.slice(chosen.index)
    }
  }

  const conditionFirst = /^\s*(?:if|when|whenever|in case|on condition that|provided that)\b/i.test(before)
  if (conditionFirst || thenIndex >= 0 || chosen.index > 0) {
    let condition = before
    condition = condition.replace(/\b(?:then|so)\s*$/i, '')
    return {
      decision: decisionFromWord(chosen.word),
      condition,
      outcome: text.slice(chosen.index)
    }
  }

  return {
    decision: decisionFromWord(chosen.word),
    condition: before,
    outcome: text.slice(chosen.index)
  }
}

function parseReason(outcomeText) {
  const c = maskDoubleQuoted(outcomeText).toLowerCase()
  if (/account takeover/.test(c)) return 'ACCOUNT_TAKEOVER'
  if (/mule activity/.test(c)) return 'MULE_ACTIVITY'
  if (/social engineering scam|social engineering/.test(c)) return 'SOCIAL_ENGINEERING_SCAM'
  if (/card testing/.test(c)) return 'CARD_TESTING'
  if (/dormant reactivation|dormant account/.test(c)) return 'DORMANT_REACTIVATION'
  return 'NONE'
}

function stripFixedFeatureFilters(fact, clause) {
  let text = clause
  const c = text.toLowerCase()
  if (fact === 'f.dev_big_60m') {
    text = text
      .replace(/\b(?:whose|with|where)?\s*(?:an?\s+)?(?:event\.)?amount\s*(?:is|was|of)?\s*(?:at least|>=)?\s*10000\b/gi, ' ')
  }
  if (fact === 'f.small_card_10m') {
    text = text
      .replace(/\b(?:of|with|whose|where)?\s*(?:an?\s+)?(?:event\.)?amount\s*(?:is|was|of)?\s*(?:at most|no more than|<=)?\s*100\b/gi, ' ')
      .replace(/\b(?:at most|no more than|<=)\s*100\b/gi, ' ')
  }
  return text
}

function findLastMatch(text, patterns) {
  let best = null
  for (const pattern of patterns) {
    const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g')
    let m
    while ((m = re.exec(text)) !== null) {
      if (!best || m.index > best.index) best = { index: m.index, value: m[1], match: m[0] }
      if (m.index === re.lastIndex) re.lastIndex++
    }
  }
  return best
}

function parseListValues(original, masked, startIndex, enumFact = null) {
  const tail = original.slice(startIndex)
  const cTail = masked.slice(startIndex).toLowerCase()
  if (/empty list|no values|nothing\b/.test(cTail)) return []
  const quoted = extractQuotedStrings(tail)
  if (quoted.length > 0) {
    return quoted.map((v) => (enumFact ? mapEnumValue(enumFact, v) : v))
  }
  const cleaned = stripEdgePunctuation(
    tail.replace(/\b(?:which|and|or)\b/gi, ' ')
  )
  if (!cleaned) return []
  return cleaned
    .split(/\s*,\s*|\s+or\s+|\s+and\s+/i)
    .map((v) => stripEdgePunctuation(v))
    .filter((v) => v.length > 0)
    .map((v) => (enumFact ? mapEnumValue(enumFact, v) : v))
}

function mapEnumValue(fact, raw) {
  const value = stripEdgePunctuation(String(raw).replace(/^["\u201c]|["\u201d]$/g, '')).trim()
  const l = value.toLowerCase()
  if (fact === 'event.type') {
    if (/transfer/.test(l)) return 'TRANSFER'
    if (/cash-?out|mfs/.test(l)) return 'MFS_CASHOUT'
    if (/card payment|card transaction|card txn/.test(l)) return 'CARD_TXN'
    if (/bill payment|bill pay/.test(l)) return 'BILL_PAY'
    if (/salary credit|salary/.test(l)) return 'SALARY_CREDIT'
    if (/remittance|remit/.test(l)) return 'REMITTANCE_IN'
    if (/analyst verdict|verdict/.test(l)) return 'ANALYST_VERDICT'
    if (/beneficiary add|beneficiary/.test(l)) return 'BENEFICIARY_ADD'
    if (/device change/.test(l)) return 'DEVICE_CHANGE'
    if (/password reset|reset/.test(l)) return 'PASSWORD_RESET'
    if (/sim swap|sim/.test(l)) return 'SIM_SWAP'
    if (/login|log in/.test(l)) return 'LOGIN'
    if (/session start/.test(l)) return 'SESSION_START'
    if (/session end/.test(l)) return 'SESSION_END'
    if (/rules update/.test(l)) return 'RULES_UPDATE'
    return value.toUpperCase()
  }
  if (fact === 'event.rail') {
    if (/internal/.test(l)) return 'INTERNAL'
    if (/npsb/.test(l)) return 'NPSB'
    if (/beftn/.test(l)) return 'BEFTN'
    if (/rtgs/.test(l)) return 'RTGS'
    return value.toUpperCase()
  }
  if (fact === 'event.customer.segment') {
    if (/expat/.test(l)) return 'EXPAT_FAMILY'
    if (/salaried|salary/.test(l)) return 'SALARIED'
    if (/student/.test(l)) return 'STUDENT'
    if (/business|merchant/.test(l)) return 'BUSINESS'
    if (/elderly|senior|old/.test(l)) return 'ELDERLY'
    if (/general|ordinary|regular/.test(l)) return 'GENERAL'
    return value.toUpperCase()
  }
  if (fact === 'event.customer.age_band') {
    if (/60\s*(?:\+|or more|and (?:over|above|older)|plus)|(?:over|above|at least)\s*60/.test(l)) return '60+'
    if (/18\s*(?:-|to)\s*25/.test(l)) return '18-25'
    if (/26\s*(?:-|to)\s*35/.test(l)) return '26-35'
    if (/36\s*(?:-|to)\s*45/.test(l)) return '36-45'
    if (/46\s*(?:-|to)\s*59/.test(l)) return '46-59'
    return value
  }
  if (fact === 'event.entry_mode') {
    if (/online|internet|e-?commerce|web/.test(l)) return 'ONLINE'
    if (/pos|point of sale|in person|at (?:a )?(?:shop|store|terminal)/.test(l)) return 'POS'
    return value.toUpperCase()
  }
  if (fact === 'event.verdict') {
    if (/fraud/.test(l)) return 'FRAUD'
    if (/legit|legitimate|genuine/.test(l)) return 'LEGIT'
    return value.toUpperCase()
  }
  return value
}

function extractNumericComparison(clause, fact) {
  const text = stripFixedFeatureFilters(fact, clause)
  const masked = maskDoubleQuoted(text)
  const c = masked.toLowerCase()

  if (/\b(?:is|was)\s+(?:missing or null|null or missing|missing|null)\b|\b(?:is|was)\s+not present\b/.test(c)) {
    return { op: 'is_missing', value: null }
  }

  let m = /\b(?:is|was)\s+(one|none) of (?:these|the following)?\s*:?\s*/i.exec(c)
  if (m) {
    const values = parseListValues(text, masked, listStartAfter(masked, m)).map(Number).filter((n) => Number.isFinite(n))
    return { op: m[1].toLowerCase() === 'one' ? 'in' : 'not_in', value: values }
  }

  m = /\b(?:is not|isn'?t|was not|wasn'?t|does not equal|is different from|is something other than|is other than)\s+(?:equal to\s+)?(?:the\s+)?(?:number\s+)?(-?\d+)/i.exec(c)
  if (m) return { op: 'neq', value: Number(m[1]) }

  const gtePatterns = [
    /(?:at least|no less than|not less than|minimum of|>=)\s+(-?\d+)/gi,
    /(-?\d+)\s*(?:taka|tk|minutes?|mins?|days?|times?|hours?|%|percent)?\s*(?:ago|old)?\s*(?:or more|or greater|or above|or higher|and above)\b/gi
  ]
  const gtPatterns = [
    /(?:more than|greater than|higher than|exceeds?|over|above)\s+(-?\d+)/gi
  ]
  const ltePatterns = [
    /(?:at most|no more than|not more than|maximum of|<=)\s+(-?\d+)/gi,
    /(-?\d+)\s*(?:taka|tk|minutes?|mins?|days?|times?|hours?|%|percent)?\s*(?:ago|old)?\s*(?:or less|or fewer|or lower|and below|or under)\b/gi,
    /(?:less than|fewer than|lower than|below|under)\s+(-?\d+)/gi
  ]
  if (/^f\.mins_since_|first_seen_days|account_age_days|last_active_days/.test(fact)) {
    ltePatterns.push(/(?:within|in)\s+(?:the\s+)?(?:last\s+)?(-?\d+)\s*(?:minutes?|mins?|hours?|days?)\b/gi)
  }
  const ltPatterns = [
    /(?:less than|fewer than|lower than|below|under)\s+(-?\d+)/gi
  ]
  const eqPatterns = [
    /\b(?:is|was|equals?|equal to|exactly|is exactly)\s+(?:the\s+)?(?:number\s+)?(-?\d+)(?:\s*(?:taka|tk|minutes?|mins?|days?|times?|hours?|%|percent))?/gi
  ]

  // Explicit window phrasing is never the rule threshold unless the fact is time-based.
  const timeBased = /^f\.mins_since_|first_seen_days/.test(fact)

  if (/\b(?:is|was)\s+(?:true|false)\b/.test(c) && !timeBased) {
    return { op: 'eq', value: /\btrue\b/.test(c) }
  }

  // Order matters: "more than" is a strict operator, "at least" is inclusive.
  const negatedStrict = /(?:no|not)\s+(?:more|greater|higher|less|fewer|lower)\s+than/.test(c)
  if (!negatedStrict && /\b(?:more than|greater than|higher than|exceeds?|over|above)\b/.test(c)) {
    const best = findLastMatch(c, gtPatterns)
    if (best) return { op: 'gt', value: Number(best.value) }
  }
  if (!negatedStrict && /\b(?:less than|fewer than|lower than|below|under)\b/.test(c)) {
    const best = findLastMatch(c, ltPatterns)
    if (best) return { op: 'lt', value: Number(best.value) }
  }
  {
    const best = findLastMatch(c, gtePatterns)
    if (best) return { op: 'gte', value: Number(best.value) }
  }
  {
    const best = findLastMatch(c, ltePatterns)
    if (best) return { op: 'lte', value: Number(best.value) }
  }
  {
    const best = findLastMatch(c, eqPatterns)
    if (best) return { op: 'eq', value: Number(best.value) }
  }

  // "has made 0 outgoing payments", "has not made any ...", "no ..." => count 0
  if (/(?:has|have|had)\s+not\s+(?:made|sent|paid|used|performed)\s+any|no\s+(?:outgoing|earlier|previous)/.test(c)) {
    return { op: 'eq', value: 0 }
  }

  return null
}

function extractBooleanComparison(fact, clause) {
  const c = maskDoubleQuoted(clause).toLowerCase()
  const negative = /\b(?:not|isn'?t|wasn'?t|never|no longer)\b/.test(c)

  if (fact === 'counterparty.is_new') {
    if (/never (?:been )?(?:paid|seen|sent|transferred)|has never (?:been )?paid|first time|new payee|payee (?:is|was) new|first_seen (?:is )?(?:null|missing)|not (?:been )?paid\b.*\bbefore\b|first (?:paid|seen)/.test(c)) return { op: 'eq', value: true }
    if (/has (?:already )?(?:been )?paid\b.*\bbefore\b|is not new|not a new payee|first_seen is not null|isn'?t new/.test(c)) return { op: 'eq', value: false }
    if (/\btrue\b/.test(c)) return { op: 'eq', value: true }
    if (/\bfalse\b/.test(c)) return { op: 'eq', value: false }
    return null
  }
  if (fact === 'counterparty.confirmed_fraud') {
    if (/not .*confirmed|isn'?t .*confirmed|not a confirmed|never confirmed|not (?:a )?(?:known )?fraudster|isn'?t (?:a )?(?:known )?fraudster|no longer (?:a )?(?:known )?fraudster/.test(c)) return { op: 'eq', value: false }
    if (/confirmed|known fraudster|fraudster/.test(c)) return { op: 'eq', value: true }
    if (/\bfalse\b/.test(c)) return { op: 'eq', value: false }
    if (/\btrue\b/.test(c)) return { op: 'eq', value: true }
    return null
  }
  if (fact === 'txn.geo_is_home') {
    if (/not .*home|different (?:city|district|place)|elsewhere|away from home|not (?:the )?same/.test(c)) return { op: 'eq', value: false }
    if (/\bfalse\b/.test(c)) return { op: 'eq', value: false }
    return { op: 'eq', value: true }
  }
  if (fact === 'event.success') {
    if (/failed|failure|unsuccessful|did not succeed|not successful|was not successful|is false|equals false/.test(c)) return { op: 'eq', value: false }
    if (/succeeded|successful|worked|is true|equals true/.test(c)) return { op: 'eq', value: true }
    return null
  }
  return null
}

function extractEnumComparison(fact, clause, original) {
  const masked = maskDoubleQuoted(clause)
  const c = masked.toLowerCase()

  let m = /\b(?:is|was)\s+(one|none) of (?:these|the following)?\s*:?\s*/i.exec(c)
  if (m) {
    const values = parseListValues(original, masked, listStartAfter(masked, m), fact)
    return { op: m[1].toLowerCase() === 'one' ? 'in' : 'not_in', value: values }
  }

  m = /\b(?:is not|isn'?t|was not|wasn'?t|does not equal|is different from|is something other than|is other than)\s+(?:equal to\s+)?(?:an?\s+|the\s+)?/i.exec(c)
  if (m) {
    const tail = original.slice(m.index)
    const quoted = extractQuotedStrings(tail)
    const value = quoted.length ? quoted[0] : stripEdgePunctuation(tail.slice(m[0].length))
    if (value) return { op: 'neq', value: mapEnumValue(fact, value) }
  }

  if (fact === 'event.type') {
    const names = [
      [/analyst verdict/i, 'ANALYST_VERDICT'], [/beneficiary add/i, 'BENEFICIARY_ADD'],
      [/bill payment|bill pay/i, 'BILL_PAY'], [/card payment|card transaction|card txn/i, 'CARD_TXN'],
      [/device change/i, 'DEVICE_CHANGE'], [/password reset/i, 'PASSWORD_RESET'],
      [/sim swap/i, 'SIM_SWAP'], [/salary credit/i, 'SALARY_CREDIT'],
      [/incoming remittance|remittance/i, 'REMITTANCE_IN'], [/mfs cash-?out|cash-?out/i, 'MFS_CASHOUT'],
      [/transfer/i, 'TRANSFER'], [/login|log in/i, 'LOGIN'], [/session start/i, 'SESSION_START'],
      [/session end/i, 'SESSION_END'], [/rules update/i, 'RULES_UPDATE']
    ]
    for (const [re, value] of names) if (re.test(c)) return { op: 'eq', value }
    return null
  }

  if (fact === 'event.rail') {
    if (/internal/.test(c)) return { op: 'eq', value: 'INTERNAL' }
    const rail = /\b(NPSB|BEFTN|RTGS)\b/i.exec(original)
    if (rail) return { op: 'eq', value: rail[1].toUpperCase() }
    return null
  }

  if (fact === 'event.customer.segment') {
    const quoted = extractQuotedStrings(original)
    if (quoted.length) return { op: 'eq', value: mapEnumValue(fact, quoted[0]) }
    const direct = /\b(STUDENT|SALARIED|BUSINESS|ELDERLY|EXPAT_FAMILY|GENERAL)\b/i.exec(original)
    if (direct) return { op: 'eq', value: direct[1].toUpperCase() }
    if (/expat/.test(c)) return { op: 'eq', value: 'EXPAT_FAMILY' }
    if (/salaried|salary/.test(c)) return { op: 'eq', value: 'SALARIED' }
    if (/student/.test(c)) return { op: 'eq', value: 'STUDENT' }
    if (/business|merchant/.test(c)) return { op: 'eq', value: 'BUSINESS' }
    if (/elderly|senior/.test(c)) return { op: 'eq', value: 'ELDERLY' }
    if (/general|ordinary|regular/.test(c)) return { op: 'eq', value: 'GENERAL' }
    return null
  }

  if (fact === 'event.customer.age_band') {
    const quoted = extractQuotedStrings(original)
    if (quoted.length) return { op: 'eq', value: mapEnumValue(fact, quoted[0]) }
    const band = /\b(18-25|26-35|36-45|46-59|60\+)\b/.exec(original)
    if (band) return { op: 'eq', value: band[1] }
    if (/60\s*(?:\+|or more|and (?:over|above|older|up)|plus)|(?:over|above|at least)\s*60/.test(c)) return { op: 'eq', value: '60+' }
    if (/18\s*(?:-|to)\s*25/.test(c)) return { op: 'eq', value: '18-25' }
    if (/26\s*(?:-|to)\s*35/.test(c)) return { op: 'eq', value: '26-35' }
    if (/36\s*(?:-|to)\s*45/.test(c)) return { op: 'eq', value: '36-45' }
    if (/46\s*(?:-|to)\s*59/.test(c)) return { op: 'eq', value: '46-59' }
    return null
  }

  if (fact === 'event.entry_mode') {
    if (/online|internet|e-?commerce|web/.test(c)) return { op: 'eq', value: 'ONLINE' }
    if (/pos|point of sale|in person|at (?:a )?(?:shop|store|terminal)/.test(c)) return { op: 'eq', value: 'POS' }
    const quoted = extractQuotedStrings(original)
    if (quoted.length) return { op: 'eq', value: mapEnumValue(fact, quoted[0]) }
    return null
  }

  if (fact === 'event.verdict') {
    if (/fraud/.test(c)) return { op: 'eq', value: 'FRAUD' }
    if (/legit|legitimate|genuine/.test(c)) return { op: 'eq', value: 'LEGIT' }
    return null
  }

  return null
}

function extractTextComparison(fact, clause, original) {
  const masked = maskDoubleQuoted(clause)
  const c = masked.toLowerCase()
  const quoted = extractQuotedStrings(original)

  if (/\b(?:is|was)\s+(?:missing or null|null or missing|missing|null)\b|\b(?:is|was)\s+not present\b/.test(c)) {
    return { op: 'is_missing', value: null }
  }

  if (fact === 'event.geo' || fact === 'event.customer.home_geo') {
    let loc = /(?:made|happened|located|done|sent|performed)\s+(?:in|at|from)\s+(.+)$/i.exec(original)
    if (!loc) loc = /(?:lives|resides|is based)\s+in\s+(.+)$/i.exec(original)
    if (!loc) loc = /\bfrom\s+(.+)$/i.exec(original)
    if (loc) {
      const q = extractQuotedStrings(loc[1])
      const value = q.length ? q[0] : stripEdgePunctuation(loc[1])
      if (value) return { op: 'eq', value }
    }
  }

  if (fact === 'event.method') {
    const m2 = /(?:\bmethod\s*(?:is|was|:)\s*|\bhow\s+(?:the\s+)?password\s+was\s+reset\s*(?:is|was|:)?\s*|\breset(?:ted)?\s+(?:was\s+)?(?:done\s+)?(?:by|using|with|via|used)\s+|\bby\s+)(.+)$/i.exec(original)
    if (m2) {
      const q = extractQuotedStrings(m2[1])
      const value = q.length ? q[0] : stripEdgePunctuation(m2[1])
      if (value) return { op: 'eq', value }
    }
  }

  if (fact === 'event.counterparty.first_seen') {
    const d = /\bon\s+(\d{4}-\d{2}-\d{2})\b/i.exec(original) || /\b(\d{4}-\d{2}-\d{2})\b/.exec(original)
    if (d) return { op: 'eq', value: d[1] }
  }

  if (fact === 'event.source') {
    const m2 = /(?:paid(?:\s+the)?\s+salary(?:\s+was)?\s+by|salary\s+(?:was\s+)?paid\s+by|came\s+from|source(?:\s+of\s+(?:the\s+)?salary)?\s*(?:is|was)?|from)\s+(.+)$/i.exec(original)
    if (m2) {
      const q = extractQuotedStrings(m2[1])
      const value = q.length ? q[0] : stripEdgePunctuation(m2[1])
      if (value) return { op: 'eq', value }
    }
  }

  if (fact === 'event.source_country') {
    const m2 = /(?:came|comes|originated)\s+from\s+(.+)$/i.exec(original) ||
      /source country\s+(?:is|was)\s+(.+)$/i.exec(original) ||
      /\bfrom\s+(.+)$/i.exec(original)
    if (m2) {
      const q = extractQuotedStrings(m2[1])
      const value = q.length ? q[0] : stripEdgePunctuation(m2[1])
      if (value) return { op: 'eq', value }
    }
  }

  if (fact === 'event.biller_category') {
    const m2 = /(?:bill\s+(?:was\s+)?for|biller\s+category\s+(?:is|was)|kind\s+of\s+bill\s+(?:is|was)?)\s+(.+)$/i.exec(original)
    if (m2) {
      const q = extractQuotedStrings(m2[1])
      const value = q.length ? q[0] : stripEdgePunctuation(m2[1])
      if (value) return { op: 'eq', value }
    }
  }

  if (fact === 'event.device_id' || fact === 'event.old_device_id' || fact === 'event.new_device_id' ||
      fact === 'event.card_id') {
    const m2 = /(?:device(?:\s+id)?(?:\s+used)?\s+(?:is|was)|on\s+(?:the\s+)?device|card(?:\s+id|\s+used)?\s+(?:is|was)|used\s+(?:the\s+)?card)\s+(.+)$/i.exec(original)
    if (m2) {
      const q = extractQuotedStrings(m2[1])
      const value = q.length ? q[0] : stripEdgePunctuation(m2[1])
      if (value) return { op: 'eq', value }
    }
  }

  let m = /\b(?:contains?|includes?|has)\s+any of (?:these|the following)?\s*,?\s*(?:ignoring case|case[- ]insensitive)?\s*:?\s*/i.exec(c)
  if (m) {
    const values = parseListValues(original, masked, listStartAfter(masked, m))
    return { op: 'contains_any', value: values }
  }

  m = /\b(?:contains?|includes?)\s+(?:the\s+)?(?:text|string|word|phrase)?\s*/i.exec(c)
  if (m && quoted.length > 0) {
    return { op: 'contains_any', value: [quoted[0]] }
  }

  m = /\b(?:is|was)\s+(one|none) of (?:these|the following)?\s*:?\s*/i.exec(c)
  if (m) {
    const values = parseListValues(original, masked, listStartAfter(masked, m))
    return { op: m[1].toLowerCase() === 'one' ? 'in' : 'not_in', value: values }
  }

  m = /\b(?:is not|isn'?t|was not|wasn'?t|does not equal|is different from|is something other than|is other than)\s+(?:equal to\s+)?/i.exec(c)
  if (m) {
    const tail = original.slice(m.index)
    const q = extractQuotedStrings(tail)
    const value = q.length ? q[0] : stripEdgePunctuation(tail.slice(m[0].length))
    if (value) return { op: 'neq', value }
  }

  m = /\b(?:is|was|equals?|equal to|says?|reads?|contains?|has)\s+(?:the\s+)?/i.exec(c)
  if (m) {
    const tail = original.slice(m.index)
    const q = extractQuotedStrings(tail)
    if (q.length > 0) return { op: 'eq', value: q[0] }
    const token = stripEdgePunctuation(tail.slice(m[0].length))
    if (token) return { op: 'eq', value: token }
  }

  if (quoted.length === 1) return { op: 'eq', value: quoted[0] }
  if (quoted.length > 1) return { op: 'in', value: quoted }
  return null
}

function identifyFact(rawClause) {
  const clause = stripLeadingFillers(rawClause)
  const c = maskDoubleQuoted(clause).toLowerCase()
  const has = (re) => re.test(c)
  const minuteLike = /\b(?:minute|minutes|mins?|ago|since|how long)\b/.test(c)

  if (has(/average monthly (?:out|outgoing)|avg monthly out|monthly outgoing average/) && has(/%|percent|pct|proportion/)) {
    return 'txn.amount_pct_of_monthly_avg'
  }
  if (has(/\b(?:available balance|account balance|balance)\b|could (?:still )?spend|money left in (?:the )?account/)) return 'account.balance'
  if (has(/\b(?:hour|time of day|o'clock)\b/) && !has(/\bhours?\s+(?:before|since|window)\b/)) return 'txn.hour'

  if (has(/(?:home (?:city|district|area|geo|location)|home_geo)\s+(?:is|was|equals|=)/) || has(/customer (?:lives|resides|is based) in/)) {
    return 'event.customer.home_geo'
  }
  if (has(/(?:from|same as|matches?)\s+(?:the\s+)?(?:customer'?s?\s+)?home|geo_is_home|home (?:city|district|area|geo|location)/)) {
    return 'txn.geo_is_home'
  }

  const sinceLike = /\b(?:ago|since|latest|last|most recent|how long|how many minutes)\b/.test(c)
  if (has(/sim (?:card )?(?:was |is )?(?:swap|swapped|replac|chang)/) && minuteLike) return 'f.mins_since_sim_swap'
  if (has(/device (?:was |is )?(?:chang|switch|mov|replac)/) && minuteLike) return 'f.mins_since_device_change'
  if (has(/password (?:was )?(?:reset|changed)|reset (?:the )?password/) && minuteLike) return 'f.mins_since_reset'
  if (has(/failed (?:login|log in)|login .*fail|fail(?:ed)? to log in/) && sinceLike) return 'f.mins_since_fail'
  if (has(/successful login|logged in successfully|login .*success/) && sinceLike) return 'f.mins_since_login'
  if (has(/outgoing payment|transfers?|cash-?outs?|card payments?|bill payments?/) && has(/\bsince\b|\bago\b/)) return 'f.mins_since_out'

  // Sums, maxima and outgoing-payment counts. These must be recognised before
  // the single-kind feature blocks because "outgoing payments (transfers, MFS
  // cash-outs, card payments or bill payments)" mentions every kind.
  if (has(/transfers?.*logins?|logins?.*transfers?/) && has(/sum|total|amount/) && has(/customer/) && has(/60 minutes?/)) {
    return 'f.cust_amt_60m'
  }
  if (has(/sum|total/) && has(/transfers?/) && has(/new payees?|never (?:been )?paid|first_seen/) && has(/90 minutes?/)) {
    return 'f.out_new_sum_90m'
  }
  if (has(/largest|maximum|\bmax\b|highest|biggest/) && has(/transfers?/) && has(/60 minutes?/)) {
    return 'f.tr_max_60m'
  }
  if (has(/outgoing payments?|transfers?,\s*|\boutgoing\b/) &&
      has(/transfers?|cash-?outs?|card payments?|bill payments?|payments?/)) {
    const windowMatch = /(\d+)\s*minutes?/.exec(c)
    const n = windowMatch ? Number(windowMatch[1]) : null
    const countWords = has(/\b(?:number|count|times)\b|how many/) || has(/\d+\s+(?:or more\s+)?(?:outgoing\s+)?payments?\b/)
    const sumWords = has(/sum|total|amount|value|taka/) && !countWords
    const inc = has(/including this|including the current|current (?:event|payment|transfer) (?:also )?(?:counts|counted)/)

    if (n === 10) return 'f.out_count_10m'
    if (n === 15) return sumWords && !countWords ? 'f.out_sum_15m' : 'f.out_count_15m'
    if (n === 20) return 'f.out_count_20m'
    if (n === 25) return 'f.out_count_25m'
    if (n === 30) {
      if (sumWords && !countWords) return inc ? 'f.out_sum_30m_inc' : 'f.out_sum_30m'
      return 'f.out_count_30m'
    }
    if (n === 60) return sumWords && !countWords ? 'f.out_sum_60m' : 'f.out_cnt_60m'
    if (n === 90) return 'f.out_sum_90m'
  }

  if (has(/first[ _]seen|date (?:this |the )?customer first paid|date (?:the )?payee was first paid|first payment date|date of (?:the )?first payment|first paid date|first paid (?:this|the) payee on\b|first seen (?:this|the) payee on\b/)) {
    if (has(/days?|ago|how many days/)) return 'counterparty.first_seen_days'
    // Wording that asks whether the payee is new still reads the boolean view.
    if (has(/\bnull\b|\bmissing\b|never|not (?:been )?paid|hasn'?t paid/)) return 'counterparty.is_new'
    return 'event.counterparty.first_seen'
  }
  if (has(/never (?:paid|seen|sent|transferred)/) || has(/never been paid|first time|new payee|payee (?:is|was) new|first_seen|has never paid|not (?:been )?paid\b.*\bbefore\b|has (?:already )?(?:been )?paid\b.*\bbefore\b|first (?:paid|seen)/)) {
    if (has(/days?|ago|how many days/)) return 'counterparty.first_seen_days'
    return 'counterparty.is_new'
  }
  if (has(/confirmed|known fraudster|fraudster/)) return 'counterparty.confirmed_fraud'
  if (has(/beneficiar/) && (has(/\bminute|\bminutes|\bago\b|\bsince\b|added/))) return 'counterparty.mins_since_beneficiary_add'

  if (has(/method of (?:the )?(?:latest|last|most recent)|\b(?:latest|last|most recent) (?:password )?reset(?:'s)? method|method of (?:the )?(?:earlier|previous) password reset/)) return 'f.last_reset_method'
  if (has(/memo of (?:the )?(?:latest|last|most recent)/)) {
    if (has(/cash-?out|outgoing/)) return 'f.last_out_memo'
    return 'f.last_memo'
  }
  if (has(/new device (?:id )?of (?:the )?(?:latest|last|most recent)|(?:latest|last|most recent) device change.*new device/)) return 'f.new_device'

  // Card features
  if (has(/card payments?|card transactions?/) && has(/largest|maximum|\bmax\b|highest|biggest/)) {
    if (has(/120 minutes?/)) return 'f.card_max_120m'
    if (has(/30 minutes?/)) return 'f.card_max_30m'
  }
  if (has(/card payments?|card transactions?/) && has(/\b(?:number|count)\b|how many/)) {
    if (has(/at most 100|no more than 100|<=?\s*100|\b100\s*(?:taka|tk)?\s*or less|small/)) return 'f.small_card_10m'
    if (has(/5 minutes?/)) return 'f.card_cnt_5m'
    if (has(/10 minutes?/)) return 'f.card_count_10m'
    if (has(/15 minutes?/)) return 'f.card_txn_15m'
    if (has(/30 minutes?/)) return 'f.card_30m'
  }

  // Cash-out features
  if (has(/cash-?outs?|mfs/) && has(/largest|maximum|\bmax\b|highest|biggest/) && has(/45 minutes?/)) return 'f.cash_max_45m'
  if (has(/agents?/) && has(/cash-?out|mfs|different|number/) && has(/90 minutes?/)) return 'f.agents_90m'
  if (has(/cash-?outs?|mfs/) && has(/\b(?:number|count)\b|how many/)) {
    if (has(/same customer|customer/) && has(/60 minutes?/)) return 'f.cash_count_60m'
    if (has(/10 minutes?/)) return 'f.cashouts_10m'
  }

  if (has(/bill payments?|bills?/) && has(/\b(?:number|count)\b|how many/) && has(/20 minutes?/)) return 'f.bills_20m'

  // Failed-login features
  if (has(/failed (?:login|log in)|login .*fail|fail(?:ed)? to log in/) && has(/\b(?:number|count|times)\b|how many/)) {
    if (has(/\bdevice\b/) && has(/30 minutes?/)) return 'f.dev_fail_30m'
    if (has(/device/) && has(/30 minutes?/)) return 'f.dev_fail_30m'
    if (has(/25 minutes?/)) return 'f.failed_25m'
    if (has(/20 minutes?/)) return 'f.failed_logins_20m'
    if (has(/30 minutes?/)) return 'f.failed_logins_30m'
    if (has(/45 minutes?/)) return 'f.failed_logins_45m'
    if (has(/60 minutes?/)) return 'f.failed_logins_60m'
  }
  if (has(/failed (?:login|log in)|login .*fail|fail(?:ed)? to log in/) && has(/45 minutes?/)) return 'f.failed_logins_45m'

  // Device features
  if (has(/different .*devices?|devices?/) && has(/log ?in/) && has(/customer/) && has(/60 minutes?/)) return 'f.devices_60m'
  if (has(/different .*(?:customers?|people)/) && has(/device/) && has(/60 minutes?/)) return 'f.dev_people_60m'
  if (has(/transfers?.*cash-?outs?|cash-?outs?.*transfers?/) && has(/device/) && has(/10000|10,000/) && has(/60 minutes?/)) return 'f.dev_big_60m'

  // Payee-sender features
  if (has(/different .*(?:accounts?|senders?|people)/) && has(/sent|senders?|paid|payers?/) && has(/payee|counterparty/)) {
    if (has(/30 minutes?/)) return 'f.cp_senders_30m'
    if (has(/15 minutes?/)) return 'f.senders_15m'
    if (has(/60 minutes?/)) {
      if (has(/including this|including the current|current (?:event|transfer) (?:also )?(?:counts|counted)/)) return 'f.senders_to_cp_60m'
      return 'f.payers_60m'
    }
  }

  // Event fields and remaining built-ins
  if (has(/\bamount\b/)) return 'event.amount'
  if (has(/\brail\b|sent by|over (?:npsb|beftn|rtgs|internal)|via .*rail|internal transfer/)) return 'event.rail'
  if (has(/\bsegment\b|(?:student|salaried|business|elderly|expat|general) customers?|customer (?:is|was) (?:a |an )?(?:student|salaried|business|elderly|expat|general)/)) return 'event.customer.segment'
  if (has(/\bage\b|aged|age band/)) return 'event.customer.age_band'
  if (has(/account (?:age|was opened|has been open|is old)|days? (?:since|old).*account|account.*\bdays?\b.*\bold\b|account.*\bopened\b/)) return 'event.customer.account_age_days'
  if (has(/last active|last activity|inactive|dormant|last seen|not been active|hasn'?t been active|no activity|days? since .*active/)) return 'event.customer.last_active_days'
  if (has(/\bcustomer id\b|the customer is\b/)) return 'event.customer.id'
  if (has(/\baccount[_ ]id\b|the customer'?s? (?:own )?account|from (?:the )?account\b|\baccount (?:is|was)\b/)) return 'event.account_id'
  if (has(/average monthly outgoing|avg monthly out|monthly outgoing average/)) return 'event.customer.avg_monthly_out'
  if (has(/home (?:city|district|area|geo|location)|home_geo|usual (?:city|district)|lives in/)) return 'event.customer.home_geo'
  if (has(/\bgeo\b|made (?:in|from)|happened (?:in|at|from)|located in|from (?:a |the )?(?:city|district|place)/)) return 'event.geo'
  if (has(/old device|device before/)) return 'event.old_device_id'
  if (has(/new device|device after/)) return 'event.new_device_id'
  if (has(/\bdevice(?: id)?\b|device used|on (?:the )?device/)) return 'event.device_id'
  if (has(/\bmemo\b|\bnote\b|free text/)) return 'event.memo'
  if (has(/payee(?:'s)? account|counterparty account|account (?:of the )?payee|receiv(?:er|ing) account/)) return 'event.counterparty.account_id'
  if (has(/payee(?:'s)? bank|bank of the payee/)) return 'event.counterparty.bank'
  if (has(/payee(?:'s)? name|name of the payee/)) return 'event.counterparty.name'
  if (has(/\bagent(?: id| who)?\b/)) return 'event.agent_id'
  if (has(/entry mode|point of sale|\bpos\b|used online|online or at|at (?:a )?(?:shop|store|terminal)|in person/)) return 'event.entry_mode'
  if (has(/\bcard (?:id|number)\b|same card|\bcard used\b|\bthe card\b/)) return 'event.card_id'
  if (has(/merchant(?:'s)? id|merchant id/)) return 'event.merchant.id'
  if (has(/merchant(?:'s)? category|what the merchant sells/)) return 'event.merchant.category'
  if (has(/merchant(?:'s)? country|country of the merchant/)) return 'event.merchant.country'
  if (has(/\bbill(?:er)?\b.*\b(?:category|kind|type)\b|what (?:kind|type) of bill|the bill was for/)) return 'event.biller_category'
  if (has(/\bsalary\b.*(?:paid by|from|source)|who paid the salary|source of (?:the )?salary|paid the salary/)) return 'event.source'
  if (has(/source country|country (?:the )?remittance|where the remittance came from|remittance (?:came|comes|was sent|originated) from/)) return 'event.source_country'
  if (has(/login (?:succeeded|successful|worked)|successful login|login failed|failed login|\bsuccess\b|did not succeed|not successful|unsuccessful/)) return 'event.success'
  if (has(/reset method|method of (?:the )?(?:latest |last )?password reset|method of (?:the )?password reset|password was reset|reset by|reset was|reset used|how (?:the )?password was reset|by (?:which|what) method/)) return 'event.method'
  if (has(/beneficiary(?:'s)? account|account (?:added )?as (?:a )?beneficiary/)) return 'event.beneficiary.account_id'
  if (has(/beneficiary(?:'s)? bank|bank of (?:the )?beneficiary/)) return 'event.beneficiary.bank'
  if (has(/beneficiary(?:'s)? name|name of (?:the )?beneficiary/)) return 'event.beneficiary.name'
  if (has(/ref_seq|referenced event|earlier event(?:'s)? (?:seq|number)|seq of the verdict/)) return 'event.ref_seq'
  if (has(/\bverdict\b|\bfraud\b|\blegit\b/)) return 'event.verdict'
  if (has(/\bevent type\b|type of (?:the )?event/)) return 'event.type'

  // Plain event-type guards
  if (has(/\b(?:it is|it's|this is|this event is|the event is|the transaction is)\s+(?:a |an )?(?:transfer|cash-?out|card payment|bill payment|login|device change|sim swap|password reset|beneficiary add|salary credit|remittance|analyst verdict)\b/)) {
    return 'event.type'
  }

  return null
}

class RuleCompilationError extends Error {
  constructor(message) {
    super(message)
    this.name = 'RuleCompilationError'
  }
}

// The keyword table allows a rule to mention something it does not define
// (Rule Language 1.6, item 5). Such a rule is still valid: the unknown fact is
// simply missing. Only accept that reading when the clause has an explicit
// comparable value; otherwise the English itself could not be parsed.
function looksLikeUnknownFactComparison(clause) {
  const c = maskDoubleQuoted(clause).toLowerCase()
  if (extractQuotedStrings(clause).length > 0) return true
  if (/\b(?:true|false|null|missing|absent|present)\b/.test(c)) return true
  if (/-?\d/.test(c)) return true
  if (/\b(?:one|none) of\b|\b(?:any|all) of\b/.test(c)) return true
  if (/\b(?:contains?|includes?)\b/.test(c)) return true
  return false
}

function matchLeaf(rawClause) {
  const clause = stripLeadingFillers(rawClause)
    .replace(/\b(?:is true|holds|is the case)\s*$/i, '')
    .trim()
  if (!clause) throw new RuleCompilationError('Empty rule condition')

  const fact = identifyFact(clause)
  if (!fact) {
    if (looksLikeUnknownFactComparison(clause)) {
      // Deliberate undefined keyword: evaluated as a missing fact (always false
      // for a bare comparison, per Rule Language 1.4 and 1.6).
      return { fact: '__unknown_fact__', op: 'eq', value: true }
    }
    throw new RuleCompilationError(`Cannot parse condition: ${rawClause}`)
  }

  const original = clause
  const masked = maskDoubleQuoted(clause)
  const c = masked.toLowerCase()

  if (fact === 'event.type' || fact === 'event.rail' || fact === 'event.customer.segment' ||
      fact === 'event.customer.age_band' || fact === 'event.entry_mode' || fact === 'event.verdict') {
    const comp = extractEnumComparison(fact, clause, original)
    if (comp) return { fact, ...comp }
    throw new RuleCompilationError(`Cannot parse comparison for ${fact}: ${rawClause}`)
  }

  if (fact === 'counterparty.is_new' || fact === 'counterparty.confirmed_fraud' ||
      fact === 'txn.geo_is_home' || fact === 'event.success') {
    const comp = extractBooleanComparison(fact, clause)
    if (comp) return { fact, ...comp }
    const numeric = extractNumericComparison(clause, fact)
    if (numeric) return { fact, ...numeric }
    throw new RuleCompilationError(`Cannot parse comparison for ${fact}: ${rawClause}`)
  }

  if (fact.startsWith('event.customer.') || fact === 'account.balance' || fact === 'txn.hour' ||
      fact === 'txn.amount_pct_of_monthly_avg' || fact.startsWith('counterparty.') ||
      fact.startsWith('f.')) {
    if (fact.startsWith('f.') && fact !== 'f.last_memo' && fact !== 'f.last_out_memo' &&
        fact !== 'f.last_reset_method' && fact !== 'f.new_device') {
      const comp = extractNumericComparison(clause, fact)
      if (comp) return { fact, ...comp }
      throw new RuleCompilationError(`Cannot parse comparison for ${fact}: ${rawClause}`)
    }
    if (fact === 'f.last_memo' || fact === 'f.last_out_memo' || fact === 'f.last_reset_method' || fact === 'f.new_device') {
      const comp = extractTextComparison(fact, clause, original)
      if (comp) return { fact, ...comp }
      throw new RuleCompilationError(`Cannot parse comparison for ${fact}: ${rawClause}`)
    }
  }

  if (fact === 'event.memo' || fact === 'event.account_id' || fact === 'event.customer.id' ||
      fact === 'event.counterparty.account_id' || fact === 'event.counterparty.bank' ||
      fact === 'event.counterparty.name' || fact === 'event.counterparty.first_seen' ||
      fact === 'event.agent_id' || fact === 'event.card_id' ||
      fact === 'event.merchant.id' || fact === 'event.merchant.category' || fact === 'event.merchant.country' ||
      fact === 'event.biller_category' || fact === 'event.source' || fact === 'event.source_country' ||
      fact === 'event.method' || fact === 'event.old_device_id' || fact === 'event.new_device_id' ||
      fact === 'event.geo' || fact === 'event.device_id' || fact === 'event.customer.home_geo' ||
      fact === 'event.beneficiary.account_id' || fact === 'event.beneficiary.bank' ||
      fact === 'event.beneficiary.name') {
    const comp = extractTextComparison(fact, clause, original)
    if (comp) return { fact, ...comp }
    throw new RuleCompilationError(`Cannot parse comparison for ${fact}: ${rawClause}`)
  }

  if (fact === 'event.ref_seq') {
    const comp = extractNumericComparison(clause, fact)
    if (comp) return { fact, ...comp }
    throw new RuleCompilationError(`Cannot parse comparison for ${fact}: ${rawClause}`)
  }

  // Remaining numeric event fields.
  const numeric = extractNumericComparison(clause, fact)
  if (numeric) return { fact, ...numeric }
  throw new RuleCompilationError(`Cannot parse comparison for ${fact}: ${rawClause}`)
}

function parseCondition(raw) {
  let text = stripLeadingFillers(raw)
  text = stripEdgePunctuation(text)
  if (!text) return { all: [] }

  let m

  if ((m = /^both\s+(.+)$/i.exec(text))) {
    const parts = splitTopLevel(m[1], { commas: false, and: true, or: false })
    if (parts.length >= 2) return { all: parts.map(parseCondition) }
  }
  if ((m = /^either\s+(.+)$/i.exec(text))) {
    const parts = splitTopLevel(m[1], { commas: false, and: false, or: true })
    if (parts.length >= 2) return { any: parts.map(parseCondition) }
  }
  if ((m = /^(?:all|every one) of (?:these|the following|them)\b\s*:?\s*(.+)$/i.exec(text))) {
    const parts = splitTopLevel(m[1], { commas: true, and: true, or: false })
    return { all: parts.map(parseCondition) }
  }
  if ((m = /^(?:any|any one|one) of (?:these|the following|them)\b\s*:?\s*(.+)$/i.exec(text))) {
    const parts = splitTopLevel(m[1], { commas: true, and: true, or: true })
    return { any: parts.map(parseCondition) }
  }
  if ((m = /^(?:two|three|four|five|six|\d+)\s+(?:things|conditions|requirements)(?:\s+come together)?\b\s*:?\s*(.+)$/i.exec(text))) {
    const parts = splitTopLevel(m[1], { commas: true, and: true, or: false })
    return { all: parts.map(parseCondition) }
  }
  if (/^(?:all|every one) of an empty list of conditions\b/i.test(text)) return { all: [] }
  if (/^(?:any|any one|one) of an empty list of conditions\b/i.test(text)) return { any: [] }
  if ((m = /^(?:it is|it's) not the case that\s+(.+)$/i.exec(text))) {
    return { not: parseCondition(m[1]) }
  }
  if ((m = /^not\s+(.+)$/i.exec(text))) {
    return { not: parseCondition(m[1]) }
  }

  const protectedInfo = protectListPhrases(text)
  const protectedText = protectedInfo.text

  const conjunctionParts = splitTopLevel(protectedText, { commas: false, and: true, or: false })
    .map((p) => restoreListPhrases(p, protectedInfo.store))
    .filter((p) => p.length > 0)

  if (conjunctionParts.length > 1) {
    return { all: conjunctionParts.map(parseCondition) }
  }

  let wholeLeaf = null
  try {
    wholeLeaf = matchLeaf(restoreListPhrases(protectedText, protectedInfo.store))
  } catch (err) {
    if (!(err instanceof RuleCompilationError)) throw err
  }
  if (wholeLeaf) return wholeLeaf

  const orParts = splitTopLevel(protectedText, { commas: false, and: false, or: true })
    .map((p) => restoreListPhrases(p, protectedInfo.store))
    .filter((p) => p.length > 0)
  if (orParts.length > 1) {
    return { any: orParts.map(parseCondition) }
  }

  throw new RuleCompilationError(`Cannot parse condition: ${raw}`)
}

function collectFacts(condition, output = new Set()) {
  if (!condition || typeof condition !== 'object') return output
  if (condition.fact) {
    if (FACT_NAMES.has(condition.fact)) output.add(condition.fact)
    return output
  }
  if (Array.isArray(condition.all)) for (const c of condition.all) collectFacts(c, output)
  if (Array.isArray(condition.any)) for (const c of condition.any) collectFacts(c, output)
  if (condition.not) collectFacts(condition.not, output)
  return output
}

function compileRule(rule) {
  const stop = detectStop(rule.text)
  const cleaned = cleanStopPhrases(rule.text)
  const outcome = extractOutcome(cleaned)

  if (!outcome || !outcome.decision) {
    throw new RuleCompilationError(`Cannot parse rule outcome: ${rule.text}`)
  }

  const compiled = {
    id: rule.id,
    priority: rule.priority,
    enabled: rule.enabled,
    when: parseCondition(outcome.condition),
    then: {
      decision: outcome.decision,
      reason: parseReason(outcome.outcome),
      freeze: /freez(?:e|es|ing) the account/i.test(maskDoubleQuoted(cleaned))
    },
    stop
  }

  compiled.facts = collectFacts(compiled.when)
  return compiled
}

function compileRuleset(ruleset) {
  const compiledRules = []
  const allFacts = new Set()

  for (const rule of ruleset.rules) {
    const compiled = compileRule(rule)
    compiledRules.push(compiled)
    if (compiled.enabled) {
      for (const fact of compiled.facts) allFacts.add(fact)
    }
  }

  compiledRules.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })

  return {
    version: ruleset.version,
    default: { decision: ruleset.default.decision, reason: ruleset.default.reason },
    rules: compiledRules,
    facts: allFacts
  }
}

function sameJsonType(a, b) {
  if (a === null || b === null) return a === b
  if (typeof a === 'boolean' || typeof b === 'boolean') return typeof a === typeof b
  if (typeof a === 'number' || typeof b === 'number') return typeof a === typeof b
  if (typeof a === 'string' || typeof b === 'string') return typeof a === typeof b
  return typeof a === typeof b
}

function evaluateCondition(condition, getFact) {
  if (!condition || typeof condition !== 'object') return false

  if (Array.isArray(condition.all)) return condition.all.every((c) => evaluateCondition(c, getFact))
  if (Array.isArray(condition.any)) return condition.any.some((c) => evaluateCondition(c, getFact))
  if (condition.not) return !evaluateCondition(condition.not, getFact)

  if (!condition.fact || condition.fact === '__undefined__' || condition.fact === '__unknown_fact__') return false

  const factValue = getFact(condition.fact)
  const op = condition.op
  const value = condition.value

  if (op === 'is_missing') return factValue === undefined || factValue === null
  if (factValue === undefined || factValue === null) return false

  switch (op) {
    case 'eq':
      if (!sameJsonType(factValue, value)) return false
      return factValue === value
    case 'neq':
      if (!sameJsonType(factValue, value)) return false
      return factValue !== value
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof factValue !== 'number' || typeof value !== 'number') return false
      if (op === 'gt') return factValue > value
      if (op === 'gte') return factValue >= value
      if (op === 'lt') return factValue < value
      return factValue <= value
    }
    case 'in':
      if (!Array.isArray(value)) return false
      return value.some((v) => sameJsonType(factValue, v) && factValue === v)
    case 'not_in':
      if (!Array.isArray(value)) return false
      return !value.some((v) => sameJsonType(factValue, v) && factValue === v)
    case 'contains_any': {
      if (typeof factValue !== 'string' || !Array.isArray(value)) return false
      if (value.length === 0) return false
      const haystack = factValue.normalize('NFC').toLowerCase()
      return value.some((v) => typeof v === 'string' && haystack.includes(v.normalize('NFC').toLowerCase()))
    }
    default:
      return false
  }
}

/* ==========================================================================
 * Facts and features
 * ========================================================================== */

function getPath(object, path) {
  if (!object || typeof object !== 'object') return undefined
  let current = object
  for (const part of path.split('.')) {
    if (current === null || current === undefined || typeof current !== 'object') return undefined
    if (!own(current, part)) return undefined
    current = current[part]
  }
  return current
}

function valueSignature(value) {
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  return `${typeof value}:${JSON.stringify(value)}`
}

function sameFactValue(a, b) {
  if (a === undefined || a === null || b === undefined || b === null) return false
  return typeof a === typeof b && a === b
}

function withinWindow(pastTs, currentTs, minutes) {
  return pastTs >= currentTs - minutes * 60000 && pastTs <= currentTs
}

function historyEntryCourse(entry, { types = null, keyPath = null, keyValue = null, minutes = null, currentTs = null, predicate = null } = {}) {
  const event = entry.event
  if (types && !types.has(event.type)) return false
  if (keyPath) {
    const value = getPath(event, keyPath)
    if (!sameFactValue(value, keyValue)) return false
  }
  if (minutes !== null && !withinWindow(entry.tsMs, currentTs, minutes)) return false
  if (predicate && !predicate(event)) return false
  return true
}

function collectFeatureEvents(session, currentEvent, currentTs, options, includeCurrent) {
  const result = []
  for (const entry of session.history) {
    if (historyEntryCourse(entry, { ...options, currentTs })) result.push(entry)
  }
  if (includeCurrent) {
    const entry = { event: currentEvent, tsMs: currentTs }
    if (historyEntryCourse(entry, { ...options, currentTs })) result.push(entry)
  }
  return result
}

function latestFeatureEvent(session, options) {
  for (let i = session.history.length - 1; i >= 0; i--) {
    const entry = session.history[i]
    if (historyEntryCourse(entry, { ...options, currentTs: entry.tsMs })) return entry
  }
  return null
}

function createFactReader(session, event, tsMs) {
  const cache = new Map()

  const customerId = getPath(event, 'customer.id')
  const accountId = getPath(event, 'event.account_id') === undefined ? getPath(event, 'account_id') : getPath(event, 'event.account_id')
  const deviceId = getPath(event, 'device_id')
  const cardId = getPath(event, 'card_id')
  const counterpartyAccountId = getPath(event, 'counterparty.account_id')

  const keyed = (keyPath, keyValue, options, includeCurrent = false) => {
    if (keyValue === undefined || keyValue === null || keyValue === '') return null
    return collectFeatureEvents(session, event, tsMs, { ...options, keyPath, keyValue }, includeCurrent)
  }

  const countWhere = (entries, predicate = null) => {
    if (!entries) return null
    let count = 0
    for (const entry of entries) {
      if (!predicate || predicate(entry.event)) count++
    }
    return count
  }

  const sumWhere = (entries, predicate = null) => {
    if (!entries) return null
    let sum = 0
    for (const entry of entries) {
      if (predicate && !predicate(entry.event)) continue
      const amount = getPath(entry.event, 'amount')
      if (typeof amount === 'number' && Number.isInteger(amount)) sum += amount
    }
    return sum
  }

  const maxWhere = (entries, predicate = null) => {
    if (!entries) return null
    let max = null
    for (const entry of entries) {
      if (predicate && !predicate(entry.event)) continue
      const amount = getPath(entry.event, 'amount')
      if (typeof amount === 'number' && Number.isInteger(amount)) {
        if (max === null || amount > max) max = amount
      }
    }
    return max
  }

  const distinctCount = (entries, path) => {
    if (!entries) return null
    const values = new Set()
    for (const entry of entries) {
      const value = getPath(entry.event, path)
      if (value === undefined || value === null) continue
      values.add(valueSignature(value))
    }
    return values.size
  }

  const compute = (name) => {
    switch (name) {
      case 'account.balance': {
        if (!MONEY_OUT_TYPES.has(event.type)) return null
        const account = session.accounts.get(accountId)
        return account ? account.available : null
      }
      case 'txn.hour':
        return MONEY_OUT_TYPES.has(event.type) ? dhakaHour(tsMs) : null
      case 'txn.geo_is_home': {
        if (!TRANSFER_OR_CASH_TYPES.has(event.type)) return null
        const geo = event.geo
        const home = getPath(event, 'customer.home_geo')
        if (typeof geo !== 'string' || typeof home !== 'string') return null
        return geo === home
      }
      case 'txn.amount_pct_of_monthly_avg': {
        if (!MONEY_OUT_TYPES.has(event.type)) return null
        const amount = event.amount
        const avg = getPath(event, 'customer.avg_monthly_out')
        if (!isInteger(amount) || !isInteger(avg)) return null
        return Math.floor((amount * 100) / Math.max(1, avg))
      }
      case 'counterparty.is_new': {
        if (event.type !== 'TRANSFER') return null
        if (!event.counterparty || !own(event.counterparty, 'first_seen')) return null
        return event.counterparty.first_seen === null
      }
      case 'counterparty.first_seen_days': {
        if (event.type !== 'TRANSFER' || !event.counterparty) return null
        const firstSeen = parseCalendarDate(event.counterparty.first_seen)
        if (firstSeen === null) return null
        return Math.floor((dhakaDateMs(tsMs) - firstSeen) / 86400000)
      }
      case 'counterparty.confirmed_fraud': {
        if (event.type !== 'TRANSFER') return null
        if (typeof counterpartyAccountId !== 'string') return null
        return session.confirmedFraud.has(counterpartyAccountId)
      }
      case 'counterparty.mins_since_beneficiary_add': {
        if (event.type !== 'TRANSFER') return null
        if (typeof counterpartyAccountId !== 'string' || typeof customerId !== 'string') return null
        let latest = null
        for (const entry of session.history) {
          if (entry.event.type !== 'BENEFICIARY_ADD') continue
          if (getPath(entry.event, 'customer.id') !== customerId) continue
          if (getPath(entry.event, 'beneficiary.account_id') !== counterpartyAccountId) continue
          latest = entry
        }
        return latest ? wholeMinutesBetween(tsMs, latest.tsMs) : null
      }

      case 'f.agents_90m': {
        const entries = keyed('account_id', accountId, { types: new Set(['MFS_CASHOUT']), minutes: 90 }, true)
        return distinctCount(entries, 'agent_id')
      }
      case 'f.bills_20m':
        return countWhere(keyed('account_id', accountId, { types: new Set(['BILL_PAY']), minutes: 20 }))
      case 'f.card_30m':
        return countWhere(keyed('card_id', cardId, { types: new Set(['CARD_TXN']), minutes: 30 }))
      case 'f.card_cnt_5m':
        return countWhere(keyed('card_id', cardId, { types: new Set(['CARD_TXN']), minutes: 5 }))
      case 'f.card_count_10m':
        return countWhere(keyed('card_id', cardId, { types: new Set(['CARD_TXN']), minutes: 10 }))
      case 'f.card_max_120m':
        return maxWhere(keyed('card_id', cardId, { types: new Set(['CARD_TXN']), minutes: 120 }, true))
      case 'f.card_max_30m':
        return maxWhere(keyed('card_id', cardId, { types: new Set(['CARD_TXN']), minutes: 30 }))
      case 'f.card_txn_15m':
        return countWhere(keyed('card_id', cardId, { types: new Set(['CARD_TXN']), minutes: 15 }))
      case 'f.cash_count_60m':
        return countWhere(keyed('customer.id', customerId, { types: new Set(['MFS_CASHOUT']), minutes: 60 }))
      case 'f.cash_max_45m':
        return maxWhere(keyed('account_id', accountId, { types: new Set(['MFS_CASHOUT']), minutes: 45 }))
      case 'f.cashouts_10m':
        return countWhere(keyed('account_id', accountId, { types: new Set(['MFS_CASHOUT']), minutes: 10 }))
      case 'f.cp_senders_30m': {
        const entries = keyed('counterparty.account_id', counterpartyAccountId, { types: new Set(['TRANSFER']), minutes: 30 }, true)
        return distinctCount(entries, 'account_id')
      }
      case 'f.cust_amt_60m':
        return sumWhere(keyed('customer.id', customerId, { types: new Set(['TRANSFER', 'LOGIN']), minutes: 60 }))
      case 'f.dev_big_60m':
        return countWhere(
          keyed('device_id', deviceId, { types: new Set(['TRANSFER', 'MFS_CASHOUT']), minutes: 60 }),
          (e) => typeof e.amount === 'number' && e.amount >= 10000
        )
      case 'f.dev_fail_30m':
        return countWhere(
          keyed('device_id', deviceId, { types: new Set(['LOGIN']), minutes: 30 }),
          (e) => e.success === false
        )
      case 'f.dev_people_60m': {
        const entries = keyed('device_id', deviceId, { types: new Set(['LOGIN', 'TRANSFER']), minutes: 60 })
        return distinctCount(entries, 'customer.id')
      }
      case 'f.devices_60m': {
        const entries = keyed('customer.id', customerId, { types: new Set(['LOGIN']), minutes: 60 })
        return distinctCount(entries, 'device_id')
      }
      case 'f.failed_25m':
        return countWhere(
          keyed('customer.id', customerId, { types: new Set(['LOGIN']), minutes: 25 }),
          (e) => e.success === false
        )
      case 'f.failed_logins_20m':
        return countWhere(keyed('customer.id', customerId, { types: new Set(['LOGIN']), minutes: 20 }), (e) => e.success === false)
      case 'f.failed_logins_30m':
        return countWhere(keyed('customer.id', customerId, { types: new Set(['LOGIN']), minutes: 30 }), (e) => e.success === false)
      case 'f.failed_logins_45m':
        return countWhere(keyed('customer.id', customerId, { types: new Set(['LOGIN']), minutes: 45 }), (e) => e.success === false)
      case 'f.failed_logins_60m':
        return countWhere(keyed('customer.id', customerId, { types: new Set(['LOGIN']), minutes: 60 }), (e) => e.success === false)
      case 'f.last_memo': {
        if (accountId === undefined || accountId === null) return null
        for (let i = session.history.length - 1; i >= 0; i--) {
          const entry = session.history[i]
          if (entry.event.type !== 'TRANSFER') continue
          if (getPath(entry.event, 'account_id') !== accountId) continue
          const memo = getPath(entry.event, 'memo')
          return memo === undefined || memo === null ? null : memo
        }
        return null
      }
      case 'f.last_out_memo': {
        if (accountId === undefined || accountId === null) return null
        for (let i = session.history.length - 1; i >= 0; i--) {
          const entry = session.history[i]
          if (!TRANSFER_OR_CASH_TYPES.has(entry.event.type)) continue
          if (getPath(entry.event, 'account_id') !== accountId) continue
          const memo = getPath(entry.event, 'memo')
          return memo === undefined || memo === null ? null : memo
        }
        return null
      }
      case 'f.last_reset_method': {
        if (customerId === undefined || customerId === null) return null
        for (let i = session.history.length - 1; i >= 0; i--) {
          const entry = session.history[i]
          if (entry.event.type !== 'PASSWORD_RESET') continue
          if (getPath(entry.event, 'customer.id') !== customerId) continue
          const method = getPath(entry.event, 'method')
          return method === undefined || method === null ? null : method
        }
        return null
      }
      case 'f.mins_since_device_change': {
        if (customerId === undefined || customerId === null) return null
        let latest = null
        for (const entry of session.history) {
          if (entry.event.type === 'DEVICE_CHANGE' && getPath(entry.event, 'customer.id') === customerId) latest = entry
        }
        return latest ? wholeMinutesBetween(tsMs, latest.tsMs) : null
      }
      case 'f.mins_since_fail': {
        if (customerId === undefined || customerId === null) return null
        let latest = null
        for (const entry of session.history) {
          if (entry.event.type === 'LOGIN' && entry.event.success === false && getPath(entry.event, 'customer.id') === customerId) latest = entry
        }
        return latest ? wholeMinutesBetween(tsMs, latest.tsMs) : null
      }
      case 'f.mins_since_login': {
        if (customerId === undefined || customerId === null) return null
        let latest = null
        for (const entry of session.history) {
          if (entry.event.type === 'LOGIN' && entry.event.success === true && getPath(entry.event, 'customer.id') === customerId) latest = entry
        }
        return latest ? wholeMinutesBetween(tsMs, latest.tsMs) : null
      }
      case 'f.mins_since_out': {
        if (accountId === undefined || accountId === null) return null
        let latest = null
        for (const entry of session.history) {
          if (OUTGOING_TYPES.has(entry.event.type) && getPath(entry.event, 'account_id') === accountId) latest = entry
        }
        return latest ? wholeMinutesBetween(tsMs, latest.tsMs) : null
      }
      case 'f.mins_since_reset': {
        if (customerId === undefined || customerId === null) return null
        let latest = null
        for (const entry of session.history) {
          if (entry.event.type === 'PASSWORD_RESET' && getPath(entry.event, 'customer.id') === customerId) latest = entry
        }
        return latest ? wholeMinutesBetween(tsMs, latest.tsMs) : null
      }
      case 'f.mins_since_sim_swap': {
        if (customerId === undefined || customerId === null) return null
        let latest = null
        for (const entry of session.history) {
          if (entry.event.type === 'SIM_SWAP' && getPath(entry.event, 'customer.id') === customerId) latest = entry
        }
        return latest ? wholeMinutesBetween(tsMs, latest.tsMs) : null
      }
      case 'f.new_device': {
        if (customerId === undefined || customerId === null) return null
        for (let i = session.history.length - 1; i >= 0; i--) {
          const entry = session.history[i]
          if (entry.event.type !== 'DEVICE_CHANGE') continue
          if (getPath(entry.event, 'customer.id') !== customerId) continue
          const value = getPath(entry.event, 'new_device_id')
          return value === undefined || value === null ? null : value
        }
        return null
      }
      case 'f.out_cnt_60m':
        return countWhere(keyed('account_id', accountId, { types: OUTGOING_TYPES, minutes: 60 }))
      case 'f.out_count_10m':
        return countWhere(keyed('account_id', accountId, { types: OUTGOING_TYPES, minutes: 10 }))
      case 'f.out_count_15m':
        return countWhere(keyed('account_id', accountId, { types: OUTGOING_TYPES, minutes: 15 }))
      case 'f.out_count_20m':
        return countWhere(keyed('account_id', accountId, { types: OUTGOING_TYPES, minutes: 20 }))
      case 'f.out_count_25m':
        return countWhere(keyed('account_id', accountId, { types: OUTGOING_TYPES, minutes: 25 }))
      case 'f.out_count_30m':
        return countWhere(keyed('account_id', accountId, { types: OUTGOING_TYPES, minutes: 30 }))
      case 'f.out_new_sum_90m':
        return sumWhere(
          keyed('account_id', accountId, { types: new Set(['TRANSFER']), minutes: 90 }),
          (e) => {
            const firstSeen = getPath(e, 'counterparty.first_seen')
            return firstSeen === undefined || firstSeen === null
          }
        )
      case 'f.out_sum_15m':
        return sumWhere(keyed('account_id', accountId, { types: OUTGOING_TYPES, minutes: 15 }))
      case 'f.out_sum_30m':
        return sumWhere(keyed('account_id', accountId, { types: OUTGOING_TYPES, minutes: 30 }))
      case 'f.out_sum_30m_inc':
        return sumWhere(keyed('account_id', accountId, { types: OUTGOING_TYPES, minutes: 30 }, true))
      case 'f.out_sum_60m':
        return sumWhere(keyed('account_id', accountId, { types: OUTGOING_TYPES, minutes: 60 }))
      case 'f.out_sum_90m':
        return sumWhere(keyed('account_id', accountId, { types: OUTGOING_TYPES, minutes: 90 }))
      case 'f.payers_60m': {
        const entries = keyed('counterparty.account_id', counterpartyAccountId, { types: new Set(['TRANSFER']), minutes: 60 })
        return distinctCount(entries, 'account_id')
      }
      case 'f.senders_15m': {
        const entries = keyed('counterparty.account_id', counterpartyAccountId, { types: new Set(['TRANSFER']), minutes: 15 }, true)
        return distinctCount(entries, 'account_id')
      }
      case 'f.senders_to_cp_60m': {
        const entries = keyed('counterparty.account_id', counterpartyAccountId, { types: new Set(['TRANSFER']), minutes: 60 }, true)
        return distinctCount(entries, 'account_id')
      }
      case 'f.small_card_10m':
        return countWhere(
          keyed('card_id', cardId, { types: new Set(['CARD_TXN']), minutes: 10 }),
          (e) => typeof e.amount === 'number' && e.amount <= 100
        )
      case 'f.tr_max_60m':
        return maxWhere(keyed('account_id', accountId, { types: new Set(['TRANSFER']), minutes: 60 }))
      default:
        // Direct event fields (amount, type, rail, customer.*, memo, ...).
        if (typeof name === 'string' && name.startsWith('event.')) {
          const value = getPath(event, name.slice('event.'.length))
          return value === undefined ? null : value
        }
        return null
    }
  }

  return (name) => {
    if (cache.has(name)) return cache.get(name)
    let value
    try {
      value = compute(name)
    } catch (err) {
      console.error('Fact computation failed:', name, err)
      value = null
    }
    if (value === undefined) value = null
    cache.set(name, value)
    return value
  }
}

function buildFactsObject(session, event, tsMs) {
  if (!session.ruleset) return {}
  const getFact = createFactReader(session, event, tsMs)
  const facts = {}
  for (const name of session.ruleset.facts) {
    facts[name] = getFact(name)
  }
  return facts
}

/* ==========================================================================
 * Sessions, ledger, buffering and the decision engine
 * ========================================================================== */

const sessions = new Map()

function createSession(event) {
  const accounts = new Map()
  for (const account of event.config.accounts) {
    accounts.set(account.account_id, {
      account_id: account.account_id,
      customer_id: account.customer_id,
      available: account.balance
    })
  }

  return {
    id: event.session_id,
    config: {
      night_start: event.config.night_start,
      night_end: event.config.night_end,
      hold_capacity_per_hour: event.config.hold_capacity_per_hour,
      gap_timeout_ms: event.config.gap_timeout_ms
    },
    accounts,
    ruleset: null,
    fallbackDefault: {
      decision: event.config.rules.default.decision,
      reason: event.config.rules.default.reason
    },
    history: [],
    nextSeq: 1,
    pending: new Map(),
    processed: new Map(),
    timer: null,
    lastTs: null,
    frozenAccounts: new Set(),
    confirmedFraud: new Set(),
    holdCounts: new Map(),
    holds: new Map()
  }
}

function buildExplanation(decision, reasons, matchedRules, facts, suffix = '') {
  const reasonText = reasons.length ? reasons.join(', ') : 'NONE'
  const ruleText = matchedRules.length ? ` by ${matchedRules.join(', ')}` : ''
  const factPairs = facts && typeof facts === 'object'
    ? Object.entries(facts).map(([key, value]) => `${key}=${value === null ? 'null' : JSON.stringify(value)}`).join(', ')
    : ''
  let text = `${decision}${ruleText} (${reasonText})`
  if (suffix) text += `; ${suffix}`
  if (factPairs) text += `; facts: ${factPairs}`
  return `${text}.`
}

function processMoneyIn(session, event) {
  const account = session.accounts.get(event.account_id)
  account.available += event.amount
  return {
    status: 200,
    body: {
      decision: 'APPROVE',
      reason_codes: ['NONE'],
      matched_rules: [],
      actions: [],
      balance_after: account.available,
      explanation: 'Incoming funds are always credited.'
    }
  }
}

function processMoneyOut(session, event, tsMs) {
  const account = session.accounts.get(event.account_id)
  const amount = event.amount
  const seq = event.seq

  if (session.frozenAccounts.has(event.account_id)) {
    return {
      status: 200,
      body: {
        decision: 'DECLINE',
        reason_codes: ['ACCOUNT_FROZEN'],
        matched_rules: [],
        actions: [],
        balance_after: account.available,
        explanation: 'The source account is frozen.'
      }
    }
  }

  if (account.available < amount) {
    return {
      status: 200,
      body: {
        decision: 'DECLINE',
        reason_codes: ['INSUFFICIENT_FUNDS'],
        matched_rules: [],
        actions: [],
        balance_after: account.available,
        explanation: 'The available balance is lower than the amount.'
      }
    }
  }

  const getFact = createFactReader(session, event, tsMs)
  const matched = []
  let winningDecision = null
  let freezeMatched = false

  if (session.ruleset) {
    for (const rule of session.ruleset.rules) {
      if (!rule.enabled) continue
      if (!evaluateCondition(rule.when, getFact)) continue

      matched.push({ id: rule.id, decision: rule.then.decision, reason: rule.then.reason })
      if (winningDecision === null ||
          DECISION_SEVERITY[rule.then.decision] > DECISION_SEVERITY[winningDecision]) {
        winningDecision = rule.then.decision
      }
      if (rule.then.decision === 'DECLINE' && rule.then.freeze) freezeMatched = true
      if (rule.stop) break
    }
  }

  const matchedRules = matched.map((entry) => entry.id)
  let decision
  let reasons

  if (session.ruleset && matched.length > 0) {
    decision = winningDecision
    reasons = matched
      .filter((entry) => entry.decision === winningDecision)
      .map((entry) => entry.reason)
  } else if (session.ruleset) {
    decision = session.ruleset.default.decision
    reasons = [session.ruleset.default.reason]
  } else {
    decision = session.fallbackDefault.decision
    reasons = [session.fallbackDefault.reason]
  }

  if (!DECISIONS.has(decision)) decision = 'APPROVE'
  if (reasons.length === 0) reasons.push('NONE')

  const facts = buildFactsObject(session, event, tsMs)

  // Step 5: hold capacity.
  if (decision === 'HOLD') {
    const hour = dhakaHour(tsMs)
    const used = session.holdCounts.get(hour) || 0
    if (used >= session.config.hold_capacity_per_hour) {
      decision = 'APPROVE'
      reasons.length = 0
      reasons.push('HOLD_CAPACITY_EXCEEDED')
    } else {
      session.holdCounts.set(hour, used + 1)
    }
  }

  // Step 6: freeze.
  const actions = []
  if (decision === 'DECLINE' && freezeMatched) {
    actions.push({ type: 'FREEZE', account_id: event.account_id })
    session.frozenAccounts.add(event.account_id)
  }

  // Step 7: apply money effect.
  if (decision === 'APPROVE') {
    account.available -= amount
    if (event.type === 'TRANSFER' && event.rail === 'INTERNAL') {
      const receiver = session.accounts.get(event.counterparty.account_id)
      if (receiver) receiver.available += amount
    }
  } else if (decision === 'HOLD') {
    account.available -= amount
    session.holds.set(seq, {
      status: 'open',
      account_id: event.account_id,
      amount,
      receiverAccountId: event.type === 'TRANSFER' && event.rail === 'INTERNAL'
        ? event.counterparty.account_id
        : null
    })
  }

  return {
    status: 200,
    body: {
      decision,
      reason_codes: reasons,
      matched_rules: matchedRules,
      actions,
      balance_after: account.available,
      facts,
      explanation: buildExplanation(decision, reasons, matchedRules, facts)
    }
  }
}

function processAnalystVerdict(session, event) {
  const ref = session.processed.get(event.ref_seq)
  if (ref && ref.event && ref.event.type === 'TRANSFER' && event.verdict === 'FRAUD') {
    const payee = getPath(ref.event, 'counterparty.account_id')
    if (typeof payee === 'string') session.confirmedFraud.add(payee)
  }

  const hold = session.holds.get(event.ref_seq)
  if (hold && hold.status === 'open') {
    if (event.verdict === 'FRAUD') {
      const sender = session.accounts.get(hold.account_id)
      if (sender) sender.available += hold.amount
      hold.status = 'released'
    } else if (event.verdict === 'LEGIT') {
      hold.status = 'captured'
      if (hold.receiverAccountId) {
        const receiver = session.accounts.get(hold.receiverAccountId)
        if (receiver) receiver.available += hold.amount
      }
    }
  }

  return { status: 200, body: ackBody() }
}

function processEvent(session, event, env) {
  if (session.lastTs !== null && env.tsMs <= session.lastTs) {
    return { status: 400, body: errorBody('INVALID_FIELD'), consumeSeq: false }
  }

  session.lastTs = env.tsMs

  switch (event.type) {
    case 'SESSION_START': {
      try {
        session.ruleset = compileRuleset(event.config.rules)
        return { status: 200, body: ackBody(), consumeSeq: true }
      } catch (err) {
        console.error('Ruleset compilation failed:', err)
        return { status: 422, body: errorBody('COMPILATION_FAILED'), consumeSeq: true }
      }
    }
    case 'RULES_UPDATE': {
      try {
        const compiled = compileRuleset(event.rules)
        session.ruleset = compiled
        return { status: 200, body: ackBody(), consumeSeq: true }
      } catch (err) {
        console.error('Ruleset compilation failed:', err)
        return { status: 422, body: errorBody('COMPILATION_FAILED'), consumeSeq: true }
      }
    }
    case 'SESSION_END':
      return { status: 200, body: ackBody(), consumeSeq: true }
    case 'ANALYST_VERDICT':
      return { ...processAnalystVerdict(session, event), consumeSeq: true }
    case 'SALARY_CREDIT':
    case 'REMITTANCE_IN':
      return { ...processMoneyIn(session, event), consumeSeq: true }
    case 'TRANSFER':
    case 'MFS_CASHOUT':
    case 'CARD_TXN':
    case 'BILL_PAY':
      return { ...processMoneyOut(session, event, env.tsMs), consumeSeq: true }
    default:
      return { status: 200, body: ackBody(), consumeSeq: true }
  }
}

function validateSessionSpecific(event, session) {
  if (MONEY_IN_TYPES.has(event.type) || MONEY_OUT_TYPES.has(event.type)) {
    const account = session.accounts.get(event.account_id)
    if (!account) return fail(400, 'UNKNOWN_ACCOUNT')
    if (event.customer && account.customer_id !== event.customer.id) return fail(400, 'INVALID_FIELD')

    if (event.type === 'TRANSFER' && event.rail === 'INTERNAL') {
      if (!session.accounts.has(event.counterparty.account_id)) return fail(400, 'UNKNOWN_ACCOUNT')
    }
  }

  // A verdict may name an event that has not been processed yet ("is still in
  // the future", Problem Statement §10.4). It is accepted and has no effect.
  return null
}

function clearGapTimer(session) {
  if (session.timer) {
    clearTimeout(session.timer)
    session.timer = null
  }
}

function drainSession(session) {
  while (session.pending.has(session.nextSeq)) {
    const seq = session.nextSeq
    const entry = session.pending.get(seq)
    session.pending.delete(seq)
    clearGapTimer(session)

    let result
    try {
      result = processEvent(session, entry.event, entry.env)
    } catch (err) {
      console.error('Event processing failed:', err)
      result = { status: 500, body: { error: 'INTERNAL_SERVER_ERROR' }, consumeSeq: true }
    }

    if (result.consumeSeq) {
      session.processed.set(seq, {
        status: result.status,
        body: result.body,
        payload: entry.payload,
        event: entry.event,
        tsMs: entry.env.tsMs
      })
      session.history.push({ event: entry.event, tsMs: entry.env.tsMs })
      session.nextSeq = seq + 1
      for (const waiter of entry.waiters) waiter({ status: result.status, body: result.body })
    } else {
      for (const waiter of entry.waiters) waiter({ status: result.status, body: result.body })
      break
    }
  }

  if (session.pending.size > 0) ensureGapTimer(session)
  else clearGapTimer(session)
}

function ensureGapTimer(session) {
  if (session.timer) return
  if (session.pending.size === 0) return
  if (session.pending.has(session.nextSeq)) return

  const delay = Math.max(1, session.config.gap_timeout_ms)
  session.timer = setTimeout(() => {
    session.timer = null
    if (session.pending.size === 0) return

    if (!session.pending.has(session.nextSeq)) {
      let minSeq = Infinity
      for (const key of session.pending.keys()) {
        if (key < minSeq) minSeq = key
      }
      if (minSeq !== Infinity) session.nextSeq = minSeq
    }

    drainSession(session)
  }, delay)

  if (typeof session.timer.unref === 'function') session.timer.unref()
}

function enqueueEvent(session, event, env, payload) {
  return new Promise((resolve) => {
    const existing = session.pending.get(event.seq)
    if (existing) {
      existing.waiters.push(resolve)
    } else {
      session.pending.set(event.seq, {
        event,
        env,
        payload,
        waiters: [resolve]
      })
    }

    if (event.seq === session.nextSeq) {
      drainSession(session)
    } else {
      ensureGapTimer(session)
    }
  })
}

async function handleIncoming(body) {
  if (!isObject(body)) return { status: 400, body: errorBody('MALFORMED_JSON') }

  const envelopeCheck = validateEnvelope(body)
  if (!envelopeCheck.ok) return { status: envelopeCheck.status, body: errorBody(envelopeCheck.error) }
  const env = envelopeCheck

  const sessionId = body.session_id
  const seq = body.seq
  let session = sessions.get(sessionId)

  if (session) {
    const processed = session.processed.get(seq)
    if (processed) {
      if (sameDeliveryPayload(body, processed.payload)) {
        return { status: processed.status, body: processed.body }
      }
      return { status: 409, body: errorBody('PAYLOAD_MISMATCH') }
    }

    const pending = session.pending.get(seq)
    if (pending) {
      if (!sameDeliveryPayload(body, pending.payload)) {
        return { status: 409, body: errorBody('PAYLOAD_MISMATCH') }
      }
      return new Promise((resolve) => pending.waiters.push(resolve))
    }

    if (seq < session.nextSeq) {
      return { status: 409, body: errorBody('STALE_SEQ') }
    }
  }

  if (!session && body.type !== 'SESSION_START') {
    return { status: 400, body: errorBody('UNKNOWN_SESSION') }
  }

  const fieldCheck = validateTypeFields(body, body.type)
  if (fieldCheck) return { status: fieldCheck.status, body: errorBody(fieldCheck.error) }

  if (session) {
    if (body.type === 'SESSION_START') {
      return { status: 400, body: errorBody('INVALID_FIELD') }
    }
    const specificCheck = validateSessionSpecific(body, session)
    if (specificCheck) return { status: specificCheck.status, body: errorBody(specificCheck.error) }
  } else {
    session = createSession(body)
    sessions.set(sessionId, session)
  }

  return enqueueEvent(session, body, env, body)
}

/* ==========================================================================
 * HTTP routes
 * ========================================================================== */

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' })
})

app.get('/', (req, res) => {
  res.send('Welcome to Byte City Hackathon!')
})

app.post('/decide', async (req, res) => {
  try {
    const result = await handleIncoming(req.body)
    res.status(result.status).json(result.body)
  } catch (err) {
    console.error('Unhandled /decide error:', err)
    res.status(500).json({ error: 'INTERNAL_SERVER_ERROR' })
  }
})

app.use((req, res) => {
  res.status(404).json({ error: 'Route not found' })
})

app.use((err, req, res, next) => {
  if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
    return res.status(400).json({ error: 'MALFORMED_JSON' })
  }
  console.error(err)
  res.status(err && err.status ? err.status : 500).json({ error: 'INTERNAL_SERVER_ERROR' })
})

async function startServer() {
  app.listen(port, () => {
    console.log(`Server running on port ${port}`)
  })
}

if (process.env.SKIP_SERVER !== '1') startServer()

export {
  RuleCompilationError,
  compileRule,
  compileRuleset,
  parseCondition,
  matchLeaf,
  identifyFact,
  extractOutcome,
  evaluateCondition
}

