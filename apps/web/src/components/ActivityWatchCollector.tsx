import { useEffect } from "react";
import { api } from "../lib/api";
import { getMeta, setMeta } from "../lib/local-store";

interface ActivityWatchEvent {
  bucket_id: string;
  bucket_client: string;
  bucket_type: string;
  event_id: string;
  timestamp: string;
  duration: number;
  data: Record<string, unknown>;
}

interface ActivityWatchBatch {
  available: boolean;
  events: ActivityWatchEvent[];
  latest_event_ids: Record<string, number>;
  buckets: string[];
  error: string | null;
}


/**
 * Quiet desktop-only collector. Raw ActivityWatch records stay local until the authenticated
 * Talorys API accepts the batch; the cursor advances only after a successful upload.
 */
export function ActivityWatchCollector() {
  useEffect(() => {
    const invoke = window.__TAURI__?.core?.invoke;
    if (typeof invoke !== "function") return;

    let disposed = false;
    let running = false;
    const cursorKey = "activitywatch-after-event-ids";

    const collect = async () => {
      if (disposed || running) return;
      running = true;
      try {
        // Check consent every poll so disabling collection takes effect in open desktop sessions.
        const settings = await api<{ settings: { activityWatch: { enabled: boolean } } }>("/settings");
        if (!settings.settings.activityWatch.enabled) return;
        const cursor = await getMeta<Record<string, number>>(cursorKey) ?? {};
        const batch = await invoke<ActivityWatchBatch>("activitywatch_collect", { afterEventIds: cursor });
        if (disposed || !batch.available) return;
        // The ingestion schema caps each request, and several ActivityWatch watchers may
        // each return a batch. Upload bounded chunks and only advance cursors after all succeed.
        for (let index = 0; index < batch.events.length; index += 100) {
          const events = batch.events.slice(index, index + 100);
          await api("/productivity/activity/ingest", {
            method: "POST",
            body: { events },
          });
        }
        // Persist cursors only after cloud ingestion has succeeded (or when there was no new data).
        await setMeta(cursorKey, batch.latest_event_ids);
      } catch {
        // Offline devices retain the previous cursor and retry on the next poll.
      } finally {
        running = false;
      }
    };

    void collect();
    const interval = window.setInterval(() => void collect(), 45_000);
    return () => {
      disposed = true;
      window.clearInterval(interval);
    };
  }, []);

  return null;
}
