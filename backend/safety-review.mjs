// Human decisions are stored separately from automated moderation verdicts.
// Public reports never create holds, restrictions, or allow decisions.
// Only an authenticated Cloudflare D1 operator can append staff decisions.
const CASES = `CREATE TABLE IF NOT EXISTS ai_safety_review_cases (
  id TEXT PRIMARY KEY,
  contact_message_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK(kind IN ('safety_report','safety_appeal')),
  claimed_job_id TEXT,
  state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','awaiting_information','escalated','closed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;
const DECISIONS = `CREATE TABLE IF NOT EXISTS ai_safety_review_decisions (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL,
  job_id TEXT,
  action TEXT NOT NULL CHECK(action IN ('request_information','escalate','hold_output','release_hold','restrict_account','restore_account','close_case')),
  reason_code TEXT NOT NULL CHECK(reason_code IN ('confirmed_policy_violation','mistaken_decision','insufficient_evidence','additional_information','external_reporting_required','review_completed')),
  operator_ref TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(case_id) REFERENCES ai_safety_review_cases(id)
)`;
const HOLDS = `CREATE TABLE IF NOT EXISTS ai_safety_output_holds (
  job_id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  created_at TEXT NOT NULL
)`;

// Enforce staff changes and append the decision in one SQLite statement.
// Staff must supply the independently verified job reference, not blindly
// trust a reference entered by the reporter. Holds never change an allow
// verdict or manufacture new evidence, and removal never overrides a veto.
const VALIDATE = `CREATE TRIGGER IF NOT EXISTS validate_ai_safety_review_decision
BEFORE INSERT ON ai_safety_review_decisions
BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM ai_safety_review_cases WHERE id=NEW.case_id)
    THEN RAISE(ABORT, 'unknown_case') END;
  SELECT CASE WHEN length(NEW.operator_ref)<1 OR length(NEW.operator_ref)>64
    OR NEW.operator_ref GLOB '*[^A-Za-z0-9_.-]*'
    THEN RAISE(ABORT, 'invalid_operator_ref') END;
  SELECT CASE WHEN NEW.action IN ('hold_output','release_hold')
    AND (NEW.job_id IS NULL OR NOT EXISTS (SELECT 1 FROM ai_jobs WHERE id=NEW.job_id))
    THEN RAISE(ABORT, 'unknown_job') END;
  SELECT CASE WHEN NEW.action IN ('restrict_account','restore_account') AND
    (NEW.job_id IS NULL OR (NOT EXISTS (SELECT 1 FROM ai_jobs WHERE id=NEW.job_id)
       AND NOT EXISTS (SELECT 1 FROM ai_safety_checks WHERE job_id=NEW.job_id)))
    THEN RAISE(ABORT, 'unknown_job') END;
  SELECT CASE WHEN NEW.action IN ('hold_output','restrict_account') AND NEW.reason_code != 'confirmed_policy_violation'
    THEN RAISE(ABORT, 'enforcement_requires_confirmed_violation') END;
  SELECT CASE WHEN NEW.action IN ('release_hold','restore_account') AND NEW.reason_code != 'mistaken_decision'
    THEN RAISE(ABORT, 'release_requires_review') END;
  SELECT CASE WHEN NEW.action='release_hold' AND NOT EXISTS (SELECT 1 FROM ai_safety_output_holds WHERE job_id=NEW.job_id)
    THEN RAISE(ABORT, 'unknown_hold') END;
END`;
const APPLY = `CREATE TRIGGER IF NOT EXISTS apply_ai_safety_review_decision
AFTER INSERT ON ai_safety_review_decisions
BEGIN
  INSERT INTO ai_safety_output_holds (job_id,case_id,reason_code,created_at)
    SELECT NEW.job_id,NEW.case_id,NEW.reason_code,NEW.created_at WHERE NEW.action='hold_output'
    ON CONFLICT(job_id) DO UPDATE SET case_id=excluded.case_id,reason_code=excluded.reason_code,created_at=excluded.created_at;
  DELETE FROM ai_safety_output_holds WHERE job_id=NEW.job_id AND NEW.action='release_hold';
  INSERT INTO ai_safety_restrictions (user_id,reason_code,created_at)
    SELECT COALESCE((SELECT user_id FROM ai_jobs WHERE id=NEW.job_id),
                    (SELECT user_id FROM ai_safety_checks WHERE job_id=NEW.job_id LIMIT 1)),
      'operator_reviewed_violation',NEW.created_at WHERE NEW.action='restrict_account'
    ON CONFLICT(user_id) DO UPDATE SET reason_code=excluded.reason_code,created_at=excluded.created_at;
  DELETE FROM ai_safety_restrictions
    WHERE NEW.action='restore_account'
    AND user_id=COALESCE((SELECT user_id FROM ai_jobs WHERE id=NEW.job_id),
                         (SELECT user_id FROM ai_safety_checks WHERE job_id=NEW.job_id LIMIT 1));
  UPDATE ai_safety_review_cases SET state=CASE NEW.action
    WHEN 'request_information' THEN 'awaiting_information'
    WHEN 'escalate' THEN 'escalated'
    WHEN 'close_case' THEN 'closed'
    ELSE 'open' END,updated_at=NEW.created_at WHERE id=NEW.case_id;
END`;

export const SAFETY_REVIEW_SCHEMA = [
  CASES, DECISIONS, HOLDS,
  'CREATE INDEX IF NOT EXISTS idx_ai_safety_review_case_state ON ai_safety_review_cases(state, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_ai_safety_review_history ON ai_safety_review_decisions(case_id, created_at)',
  VALIDATE, APPLY,
];

const ensured = new WeakMap();
export async function ensureSafetyReviewTables(env) {
  if (!env?.DB) throw new Error('storage_unavailable');
  let ready = ensured.get(env.DB);
  if (!ready) {
    ready = (async () => {
      for (const sql of SAFETY_REVIEW_SCHEMA) await env.DB.prepare(sql).run();
    })();
    ensured.set(env.DB, ready);
  }
  try { await ready; } catch {
    ensured.delete(env.DB);
    throw new Error('storage_unavailable');
  }
}

const CONTACT_TOPICS = new Set(['general','billing','privacy','safety_report','safety_appeal']);
export const REVIEW_ACTIONS = new Set(['request_information','escalate','hold_output','release_hold','restrict_account','restore_account','close_case']);
export const REVIEW_REASONS = new Set(['confirmed_policy_violation','mistaken_decision','insufficient_evidence','additional_information','external_reporting_required','review_completed']);
export const isCaseId = (value) => typeof value==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
export const isJobReference = (value) => typeof value==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

export function normalizeContactTopic(data) {
  const kind = data.topic === undefined ? 'general' : data.topic;
  if (!CONTACT_TOPICS.has(kind)) return null;
  if (data.jobReference !== undefined && typeof data.jobReference !== 'string') return null;
  const job = data.jobReference?.trim() || null;
  const review = kind === 'safety_report' || kind === 'safety_appeal';
  // Ignore references on other support topics. A reference is just a claim
  // until a staff member verifies it; never disclose whether a job exists.
  if (review && job !== null && !isJobReference(job)) return null;
  return { kind, job: review ? job : null, review };
}

export async function storeContactMessage(env, path, data, topic, now) {
  const id=crypto.randomUUID();
  const payload=JSON.stringify({ email:data.email.trim(), message:data.message.trim(), topic:topic.kind,
    ...(topic.job ? {jobReference:topic.job}: {}) });
  const created=new Date(now).toISOString();
  const message=env.DB.prepare('INSERT INTO shipsite_contact_messages(id,path,payload,created_at) VALUES(?,?,?,?)')
    .bind(id,path,payload,created);
  if (!topic.review) { await message.run(); return null; }
  await ensureSafetyReviewTables(env);
  const caseId=crypto.randomUUID();
  // Contact and case are committed together; a failed ledger insert cannot
  // falsely acknowledge a report that operators will never see.
  await env.DB.batch([message, env.DB.prepare(
    'INSERT INTO ai_safety_review_cases(id,contact_message_id,kind,claimed_job_id,state,created_at,updated_at) VALUES(?,?,?,?,\'open\',?,?)'
  ).bind(caseId,id,topic.kind,topic.job,created,created)]);
  return caseId;
}

export async function isOutputHeld(env, jobId) {
  await ensureSafetyReviewTables(env);
  return Boolean(await env.DB.prepare('SELECT job_id FROM ai_safety_output_holds WHERE job_id=?').bind(jobId).first());
}
