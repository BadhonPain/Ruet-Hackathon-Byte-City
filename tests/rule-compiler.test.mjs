import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import net from 'node:net'
import { fileURLToPath } from 'node:url'

process.env.SKIP_SERVER = '1'

const {
  RuleCompilationError,
  compileRule,
  compileRuleset
} = await import('../index.js')

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const VALID_RULE_TEXT =
  'If the amount is at least 50000 Taka, decline it as an account takeover, and keep checking the rest.'

const UNPARSEABLE_RULE_TEXT =
  'The customer seems suspicious and should probably be blocked.'

const UNPARSEABLE_CONDITION_TEXT =
  'If the moon is made of cheese, decline it as card testing, and keep checking the rest.'

test('valid English rule text compiles unchanged', () => {
  const compiled = compileRule({
    id: 'R-VALID',
    priority: 10,
    enabled: true,
    text: VALID_RULE_TEXT
  })

  assert.deepEqual(compiled.when, { fact: 'event.amount', op: 'gte', value: 50000 })
  assert.deepEqual(compiled.then, {
    decision: 'DECLINE',
    reason: 'ACCOUNT_TAKEOVER',
    freeze: false
  })
  assert.equal(compiled.stop, false)
})

test('a rule mentioning an undefined keyword is still a valid missing-fact rule', () => {
  const compiled = compileRule({
    id: 'R-UNKNOWN-FACT',
    priority: 10,
    enabled: true,
    text: 'If the customer\'s risk score is 700 or more, decline it as mule activity, and keep checking the rest.'
  })

  assert.deepEqual(compiled.when, { fact: '__unknown_fact__', op: 'eq', value: true })
  assert.equal(compiled.then.decision, 'DECLINE')
})

test('rule text without a parseable outcome throws RuleCompilationError', () => {
  assert.throws(
    () => compileRule({ id: 'R-BAD', priority: 1, enabled: true, text: UNPARSEABLE_RULE_TEXT }),
    RuleCompilationError
  )
})

test('rule text with an unparseable condition throws RuleCompilationError', () => {
  assert.throws(
    () => compileRule({ id: 'R-BAD-CONDITION', priority: 1, enabled: true, text: UNPARSEABLE_CONDITION_TEXT }),
    RuleCompilationError
  )
})

test('compileRuleset propagates a compilation failure', () => {
  assert.throws(
    () => compileRuleset({
      version: 'R-1',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        { id: 'R-OK', priority: 1, enabled: true, text: VALID_RULE_TEXT },
        { id: 'R-BAD', priority: 2, enabled: true, text: UNPARSEABLE_RULE_TEXT }
      ]
    }),
    RuleCompilationError
  )
})

/* --------------------------------------------------------------------------
 * HTTP contract: 422 {"error":"COMPILATION_FAILED"} and seq semantics
 * ------------------------------------------------------------------------ */

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function waitForHealth(base) {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${base}/health`)
      if (r.status === 200) return
    } catch {
      // server is still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('server did not become healthy')
}

const pad = (n) => String(n).padStart(2, '0')
const T = (minutes) => {
  const d = new Date(Date.UTC(2026, 11, 10, 18, 0, 0) + minutes * 60000)
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+06:00`
}

const customer = {
  id: 'C-1',
  segment: 'SALARIED',
  age_band: '26-35',
  account_age_days: 1000,
  last_active_days: 1,
  avg_monthly_out: 30000,
  home_geo: 'Rajshahi'
}

function startEvent(session, seq, rules) {
  return {
    session_id: session,
    seq,
    type: 'SESSION_START',
    ts: T(seq * 10),
    received_at: T(seq * 10),
    config: {
      night_start: T(0),
      night_end: T(500),
      hold_capacity_per_hour: 10,
      gap_timeout_ms: 1500,
      accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 100000 }],
      rules
    }
  }
}

function transferEvent(session, seq, amount) {
  return {
    session_id: session,
    seq,
    type: 'TRANSFER',
    ts: T(seq * 10),
    received_at: T(seq * 10),
    customer,
    account_id: 'A-1',
    amount,
    rail: 'NPSB',
    device_id: 'D-1',
    geo: 'Dhaka',
    counterparty: { account_id: 'X-1', bank: 'Other', name: 'Payee', first_seen: null }
  }
}

function rulesUpdate(session, seq, rules) {
  return {
    session_id: session,
    seq,
    type: 'RULES_UPDATE',
    ts: T(seq * 10),
    received_at: T(seq * 10),
    rules
  }
}

test('HTTP: unparseable SESSION_START returns 422 and leaves the default ruleset', async () => {
  const port = await getFreePort()
  const base = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, ['index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), SKIP_SERVER: '0' },
    stdio: ['ignore', 'ignore', 'pipe']
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })

  const post = async (event) => {
    const response = await fetch(`${base}/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(event)
    })
    return { status: response.status, body: await response.json() }
  }

  try {
    await waitForHealth(base)

    const badRules = {
      version: 'R-BAD',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [{ id: 'R-BAD', priority: 1, enabled: true, text: UNPARSEABLE_RULE_TEXT }]
    }
    const start = startEvent('S-422-START', 1, badRules)

    const first = await post(start)
    assert.equal(first.status, 422, stderr)
    assert.deepEqual(first.body, { error: 'COMPILATION_FAILED' })

    const duplicate = await post(start)
    assert.equal(duplicate.status, 422, stderr)
    assert.deepEqual(duplicate.body, { error: 'COMPILATION_FAILED' })

    // The night still exists with its config and accounts, and no rules: the
    // config default applies (Rule Language 1.8).
    const next = await post(transferEvent('S-422-START', 2, 1000))
    assert.equal(next.status, 200, stderr)
    assert.equal(next.body.decision, 'APPROVE')
    assert.deepEqual(next.body.reason_codes, ['NONE'])
  } finally {
    child.kill()
  }
})

test('HTTP: unparseable RULES_UPDATE returns 422 and keeps the previous ruleset', async () => {
  const port = await getFreePort()
  const base = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, ['index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), SKIP_SERVER: '0' },
    stdio: ['ignore', 'ignore', 'pipe']
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })

  const post = async (event) => {
    const response = await fetch(`${base}/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(event)
    })
    return { status: response.status, body: await response.json() }
  }

  try {
    await waitForHealth(base)

    const goodRules = {
      version: 'R-1',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [{ id: 'R-1', priority: 10, enabled: true, text: VALID_RULE_TEXT }]
    }
    const start = await post(startEvent('S-422-UPDATE', 1, goodRules))
    assert.equal(start.status, 200, stderr)
    assert.equal(start.body.decision, 'ACK')

    const update = await post(rulesUpdate('S-422-UPDATE', 2, {
      version: 'R-2',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [{ id: 'R-2', priority: 1, enabled: true, text: UNPARSEABLE_CONDITION_TEXT }]
    }))
    assert.equal(update.status, 422, stderr)
    assert.deepEqual(update.body, { error: 'COMPILATION_FAILED' })

    // R-1 must still be in force after the failed update.
    const next = await post(transferEvent('S-422-UPDATE', 3, 60000))
    assert.equal(next.status, 200, stderr)
    assert.equal(next.body.decision, 'DECLINE')
    assert.deepEqual(next.body.matched_rules, ['R-1'])
  } finally {
    child.kill()
  }
})

test('HTTP: reason_codes are deduplicated in order without changing decision precedence', async () => {
  const port = await getFreePort()
  const base = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, ['index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), SKIP_SERVER: '0' },
    stdio: ['ignore', 'ignore', 'pipe']
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })

  const post = async (event) => {
    const response = await fetch(`${base}/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(event)
    })
    return { status: response.status, body: await response.json() }
  }

  try {
    await waitForHealth(base)

    // Three matches: DECLINE, HOLD, DECLINE. The two DECLINE reasons are equal,
    // so reason_codes must contain one copy in first-seen order while NONE from
    // the HOLD rule is retained. Decision precedence stays as before: last match.
    const multiRules = {
      version: 'R-MULTI',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'R-DECLINE-1',
          priority: 10,
          enabled: true,
          text: 'If the amount is at least 50000 Taka, decline it as mule activity, and keep checking the rest.'
        },
        {
          id: 'R-HOLD',
          priority: 20,
          enabled: true,
          text: 'If the amount is at least 1000 Taka, hold it with no fraud reason, and keep checking the rest.'
        },
        {
          id: 'R-DECLINE-2',
          priority: 30,
          enabled: true,
          text: 'If the amount is at least 50000 Taka, decline it as mule activity, and keep checking the rest.'
        }
      ]
    }

    const start = await post(startEvent('S-MULTI-REASONS', 1, multiRules))
    assert.equal(start.status, 200, stderr)

    const decided = await post(transferEvent('S-MULTI-REASONS', 2, 60000))
    assert.equal(decided.status, 200, stderr)
    assert.equal(decided.body.decision, 'DECLINE')
    assert.deepEqual(decided.body.matched_rules, ['R-DECLINE-1', 'R-HOLD', 'R-DECLINE-2'])
    assert.deepEqual(decided.body.reason_codes, ['MULE_ACTIVITY', 'NONE'])
    assert.deepEqual(decided.body.actions, [])

    // Lock in the existing precedence choice: a later APPROVE match replaces an
    // earlier DECLINE match. This is deliberately not changed without a ruling.
    const lastWinsRules = {
      version: 'R-LAST',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'R-DECLINE',
          priority: 10,
          enabled: true,
          text: 'If the amount is at least 50000 Taka, decline it as mule activity, and keep checking the rest.'
        },
        {
          id: 'R-APPROVE',
          priority: 20,
          enabled: true,
          text: 'If the amount is at least 50000 Taka, approve it with no fraud reason, and keep checking the rest.'
        }
      ]
    }

    const start2 = await post(startEvent('S-MULTI-LAST', 1, lastWinsRules))
    assert.equal(start2.status, 200, stderr)

    const decided2 = await post(transferEvent('S-MULTI-LAST', 2, 60000))
    assert.equal(decided2.status, 200, stderr)
    assert.equal(decided2.body.decision, 'APPROVE')
    assert.deepEqual(decided2.body.matched_rules, ['R-DECLINE', 'R-APPROVE'])
    assert.deepEqual(decided2.body.reason_codes, ['MULE_ACTIVITY', 'NONE'])
  } finally {
    child.kill()
  }
})

test('HTTP: valid rule text still compiles and decides', async () => {
  const port = await getFreePort()
  const base = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, ['index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), SKIP_SERVER: '0' },
    stdio: ['ignore', 'ignore', 'pipe']
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })

  const post = async (event) => {
    const response = await fetch(`${base}/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(event)
    })
    return { status: response.status, body: await response.json() }
  }

  try {
    await waitForHealth(base)

    const goodRules = {
      version: 'R-1',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [{ id: 'R-1', priority: 10, enabled: true, text: VALID_RULE_TEXT }]
    }
    const start = await post(startEvent('S-VALID', 1, goodRules))
    assert.equal(start.status, 200, stderr)
    assert.equal(start.body.decision, 'ACK')

    const next = await post(transferEvent('S-VALID', 2, 60000))
    assert.equal(next.status, 200, stderr)
    assert.equal(next.body.decision, 'DECLINE')
    assert.deepEqual(next.body.matched_rules, ['R-1'])
    assert.deepEqual(next.body.reason_codes, ['ACCOUNT_TAKEOVER'])
  } finally {
    child.kill()
  }
})
