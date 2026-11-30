import { json, newId, q, type Queryable } from "./db";

/** Writes to audit_events (NFR Auditability). */
export async function audit(actor: string, action: string, recordType: string, recordId: string, detail: object = {}, db?: Queryable) {
  const sql = "INSERT INTO audit_events (id, actor, action, record_type, record_id, detail) VALUES ($1,$2,$3,$4,$5,$6)";
  const params = [newId(), actor, action, recordType, recordId, json(detail)];
  if (db) await db.query(sql, params);
  else await q(sql, params);
}

export async function notify(businessId: string, kind: string, message: string, link: string | null = null) {
  await q("INSERT INTO notifications (id, business_id, kind, message, link) VALUES ($1,$2,$3,$4,$5)", [newId(), businessId, kind, message, link]);
}

export async function logCheck(target: { runId?: string | null; finalVideoId?: string | null }, name: string, passed: boolean, detail: string) {
  // A check belongs to a run or a final video; a manual video's pre-assembly checks are logged later on the video.
  if (!target.runId && !target.finalVideoId) return;
  await q("INSERT INTO check_results (id, run_id, final_video_id, check_name, passed, detail) VALUES ($1,$2,$3,$4,$5,$6)", [
    newId(),
    target.runId ?? null,
    target.finalVideoId ?? null,
    name,
    passed,
    detail,
  ]);
}
