// Local SQLite aggregate only. The caller supplies the last pre-release instant
// and first fully rolled-out instant from reviewed deployment evidence.
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

function utcDate(date) {
  const value = new Date(date);
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || value.toISOString().slice(0,10) !== date) throw Error('Expected UTC calendar date');
  return value.getTime();
}

export function summarize(db, window, until, preEnd, postStart) {
  const hours = new Map([['6h',6],['12h',12],['24h',24]]).get(window);
  if (!hours && ![7,28].includes(Number(window))) throw Error('Choose 6h, 12h, 24h, 7 or 28');
  let end;
  if (hours) {
    end = Date.parse(until);
    if (!Number.isFinite(end) || new Date(end).toISOString() !== until) throw Error('Use an exact UTC ISO timestamp for hourly windows');
  } else {
    end = utcDate(until);
  }
  const start = end - (hours || Number(window) * 24) * 3600000;
  const pre = utcDate(preEnd), post = utcDate(postStart);
  if (post < pre || end > Date.now()) throw Error('Invalid rollout or incomplete UTC window');
  const epoch = end <= pre ? 'pre' : start >= post ? 'post' : null;
  if (!epoch) throw Error('Choose a window fully inside one deployment period');
  // Whitelists bound every output dimension, including for historical JSON.
  const sql = `
    WITH safe AS (
      SELECT event, CASE WHEN json_valid(props) THEN props ELSE '{}' END AS p
      FROM shipsite_events WHERE created_at >= ? AND created_at < ?
        AND event IN ('page_view','image_selected','mode_selected','task_start','task_complete',
          'repair_failed','export_requested','export','upgrade_click','checkout')
    ), buckets AS (
      SELECT event,
        CASE WHEN event IN ('image_selected','task_start','task_complete','repair_failed','export_requested') THEN
          CASE WHEN p->>'workspace' IN ('single','batch') THEN p->>'workspace' ELSE 'unknown' END ELSE '-' END AS workspace,
        CASE WHEN event='image_selected' THEN CASE WHEN p->>'source'='sample' THEN 'sample'
          WHEN p->>'source' IN ('picker','drop','paste') THEN 'non_sample' ELSE 'unknown' END
          WHEN event='upgrade_click' THEN CASE WHEN p->>'source'='pricing_coming_soon' THEN 'coming_soon_contact'
          WHEN p->>'source' IN ('account_menu','studio_topbar','low_credits_banner','pricing_page') THEN 'upgrade' ELSE 'unknown' END
          WHEN event='repair_failed' THEN CASE WHEN p->>'reason' IN ('cloud','local','moderation','expired')
            THEN p->>'reason' ELSE 'unknown' END ELSE '-' END AS category,
        CASE WHEN event IN ('mode_selected','task_start','task_complete','repair_failed','export','export_requested','image_selected')
          THEN CASE WHEN p->>'mode' IN ('local','ai_standard','ai_pro_hd','ai_upscale') THEN p->>'mode'
            ELSE 'unknown' END ELSE '-' END AS mode
      FROM safe
    )
    SELECT event, workspace, category, mode, COUNT(*) AS event_count FROM buckets
    GROUP BY event,workspace,category,mode HAVING COUNT(*) >= 5 ORDER BY event,workspace,category,mode`;
  const from = new Date(start).toISOString(), to = new Date(end).toISOString();
  return { coverage: 'Retained rows only. The existing 24-hour retention prevents reconstruction of full 7/28-day counts from a current snapshot.',
    windowHours: hours || Number(window)*24,
    missing: 'Unobserved activity, opt-outs, transport failures and expired rows cannot be counted. Absent cells are zero or suppressed (<5).',
    fullWindowTotal: null, confirmedRevenue: null, signupRate: null, from, untilExclusive: to, epoch, provenance: 'Public event vocabulary; individual origin unverified. Release period inferred from receipt time.',
    minimumCell: 5, confirmedPurchases: null, confirmedRefunds: null, userConversionRate: null,
    counts: db.prepare(sql).all(from, to) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [file, days, until, preEnd, postStart] = process.argv.slice(2);
  const db = new DatabaseSync(file, { readOnly: true });
  try { console.log(JSON.stringify(summarize(db, days, until, preEnd, postStart), null, 2)); }
  finally { db.close(); }
}
