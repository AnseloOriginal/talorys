import { type Database, newId, now } from "../database";
import { NotFoundError } from "../../api/errors";

export type BucketAction = "buy" | "do" | "sell" | "learn" | "visit" | "build" | "custom";
export type BucketStatus = "not_started" | "in_progress" | "completed" | "dropped" | "converted";
export interface BucketItem {
  id: string; title: string; action: BucketAction; custom_action: string | null;
  next_step: string; status: BucketStatus; target_date: string | null;
  estimated_cost: number | null; currency: string; notes: string;
  created_at: string; updated_at: string; completed_at: string | null; converted_task_id: string | null;
}
export type BucketItemInput = Partial<Pick<BucketItem, "title" | "action" | "custom_action" | "next_step" | "status" | "target_date" | "estimated_cost" | "currency" | "notes">> & Pick<BucketItem, "title" | "action">;

export class BucketListRepository {
  constructor(private readonly db: Database) {}
  list(status?: string): BucketItem[] {
    return this.db.all<BucketItem>(
      `SELECT * FROM tal_bucket_items ${status && status !== "all" ? "WHERE status = ?" : ""}
       ORDER BY CASE status WHEN 'not_started' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END,
       updated_at DESC`, ...(status && status !== "all" ? [status] : []));
  }
  get(id: string): BucketItem | null { return this.db.one<BucketItem>("SELECT * FROM tal_bucket_items WHERE id = ?", id); }
  require(id: string): BucketItem { const item = this.get(id); if (!item) throw new NotFoundError("Bucket list item not found"); return item; }
  create(input: BucketItemInput): BucketItem {
    const ts = now(), id = newId();
    this.db.run(`INSERT INTO tal_bucket_items
      (id,title,action,custom_action,next_step,status,target_date,estimated_cost,currency,notes,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,input.title.trim(),input.action,input.custom_action ?? null,input.next_step ?? "",
      input.status ?? "not_started",input.target_date ?? null,input.estimated_cost ?? null,
      input.currency ?? "NGN",input.notes ?? "",ts,ts);
    return this.require(id);
  }
  update(id: string, patch: Partial<BucketItemInput>): BucketItem {
    const current = this.require(id), next = { ...current, ...patch, updated_at: now() };
    const completedAt = patch.status === "completed" ? (current.completed_at ?? next.updated_at) :
      patch.status && patch.status !== "completed" ? null : current.completed_at;
    this.db.run(`UPDATE tal_bucket_items SET title=?,action=?,custom_action=?,next_step=?,status=?,
      target_date=?,estimated_cost=?,currency=?,notes=?,updated_at=?,completed_at=? WHERE id=?`,
      next.title.trim(),next.action,next.custom_action,next.next_step,next.status,next.target_date,
      next.estimated_cost,next.currency,next.notes,next.updated_at,completedAt,id);
    return this.require(id);
  }
  markConverted(id: string, taskId: string): BucketItem {
    this.require(id);
    this.db.run("UPDATE tal_bucket_items SET status='converted',converted_task_id=?,updated_at=? WHERE id=?",
      taskId,now(),id);
    return this.require(id);
  }
  delete(id: string): void { this.require(id); this.db.run("DELETE FROM tal_bucket_items WHERE id=?",id); }
}
