import { consentHeader, consentValue, productionOrigin } from '../lib/analytics-policy.mjs';
import { ensurePrivacyRetention, prepareAnalyticsRetentionRecord } from './privacy-retention.mjs';

export const project = 'prj_7a8aa361386ef965ae7ba907';
export const probe = request => request.headers.get('x-shipsite-probe') === '1' ? { probe: 1 } : {};
export const offer = pack => ({ plan_id: pack, offer_id: pack, moment: 'pricing', variant: 'default' });
function permitted(request, env) {
  return env.SHIPSITE_ENVIRONMENT === 'production' && env.NEXT_PUBLIC_SITE_URL === productionOrigin &&
    new URL(request.url).origin === productionOrigin && request.headers.get(consentHeader) === consentValue &&
    request.headers.get('DNT') !== '1' && request.headers.get('Sec-GPC') !== '1';
}
async function idFor(step, order) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(project + ':' + step + ':' + order));
  return 'evt_' + Array.from(new Uint8Array(bytes, 0, 8), n => n.toString(16).padStart(2,'0')).join('');
}
// This runs only after the authenticated operation succeeded. An analytics
// outage must never change the outcome of checkout or access to an image.
async function save(env, step, order, pack, path, flags) {
  await ensurePrivacyRetention(env);
  const id = await idFor(step,order);
  const at = new Date().toISOString();
  const fields = { ...offer(pack), provider:'waffo', order_id:(await idFor('order',order)).slice(4), ...flags };
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO shipsite_events
      (id,event,path,props,referrer,created_at,name,occurred_at,shipsite_project_id)
      VALUES(?,?,?,?,'',?,?,?,?)`).bind(id,step,path,JSON.stringify(fields),at,step,at,project),
    prepareAnalyticsRetentionRecord(env,id,at),
  ]);
}
export async function checkout(request,env,mode,order,pack) {
  if (mode !== 'prod' || !permitted(request,env)) return;
  try { await save(env,'checkout_started',order,pack,'/pricing/',probe(request)); } catch { /* optional */ }
}
export async function firstUse(request,env,job,user) {
  if (request.method !== 'GET' || !permitted(request,env) || job.refunded || !(job.credits_cost > 0)) return;
  try {
    const row = await env.DB.prepare(`SELECT p.id,p.pack_id FROM payment_orders p
      JOIN waffo_settlements s ON s.local_id=p.id AND s.mode='prod'
      WHERE p.user_id=? AND p.mode='prod' AND p.status IN ('paid','partially_refunded')
      AND s.charged_cents>s.refunded_cents AND p.created_at<=?
      ORDER BY p.created_at DESC LIMIT 1`).bind(user,job.created_at).first();
    if (!row) return;
    const paid = await env.DB.prepare(`SELECT props FROM shipsite_events WHERE name='purchase'
      AND shipsite_project_id=? AND json_extract(props,'$.order_id')=? AND occurred_at<=?`)
      .bind(project,(await idFor('order',row.id)).slice(4),job.created_at).first();
    if (paid) await save(env,'first_paid_use',row.id,row.pack_id,'/',JSON.parse(paid.props).probe === 1 ? { probe: 1 } : probe(request));
  } catch { /* telemetry never prevents delivery */ }
}
// Attribute only a verified settlement with a consented checkout. Keep the
// original payment reconciliation data in payment_webhook_events.
export async function settled(db,mode,order,pack,id,at) {
  if (mode !== 'prod') return;
  try {
    const start = await db.prepare("SELECT props FROM shipsite_events WHERE id=? AND name='checkout_started' AND shipsite_project_id=?")
      .bind(await idFor('checkout_started',order),project).first();
    if (!start) return;
    const fields = { ...offer(pack), provider:'waffo', order_id:(await idFor('order',order)).slice(4) };
    if (JSON.parse(start.props).probe === 1) fields.probe = 1;
    await db.prepare("UPDATE shipsite_events SET name='purchase',occurred_at=?,shipsite_project_id=?,props=? WHERE id=? AND event='purchase'")
      .bind(at,project,JSON.stringify(fields),id).run();
  } catch { /* settlement was committed independently */ }
}
