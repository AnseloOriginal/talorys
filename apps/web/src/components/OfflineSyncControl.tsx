import { useEffect, useState } from "react";
import { RefreshCw, WifiOff } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { flushOutbox } from "../lib/api";
import { getMeta, localStoreAvailable, pendingMutations } from "../lib/local-store";
import { useToast } from "../hooks/toast";

export function OfflineSyncControl() {
  const { t } = useI18n();
  const toast = useToast();
  const [online, setOnline] = useState(typeof navigator === "undefined" || navigator.onLine);
  const [pending, setPending] = useState(0);
  const [snapshotLoaded, setSnapshotLoaded] = useState(false);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      if (!localStoreAvailable()) return;
      try {
        const [records, bucketQueue, loaded] = await Promise.all([
          pendingMutations(),
          getMeta<unknown[]>("bucket-list-outbox"),
          getMeta<boolean>("snapshot-loaded"),
        ]);
        if (active) {
          setPending(records.length + (bucketQueue?.length ?? 0));
          setSnapshotLoaded(loaded === true);
        }
      } catch (error) {
        console.error("Could not read local sync status.", error);
      }
    };
    const onNetworkChange = () => {
      const connected = navigator.onLine;
      setOnline(connected);
      if (connected) {
        // Retry queued work automatically when connectivity returns.
        void flushOutbox()
          .catch((error: unknown) => console.error("Automatic offline sync failed.", error))
          .finally(() => void refresh());
      } else {
        void refresh();
      }
    };
    void refresh();
    if (navigator.onLine) {
      void flushOutbox()
        .catch((error: unknown) => console.error("Startup offline sync failed.", error))
        .finally(() => void refresh());
    }
    window.addEventListener("online", onNetworkChange);
    window.addEventListener("offline", onNetworkChange);
    window.addEventListener("talorys:sync", refresh);
    return () => {
      active = false;
      window.removeEventListener("online", onNetworkChange);
      window.removeEventListener("offline", onNetworkChange);
      window.removeEventListener("talorys:sync", refresh);
    };
  }, []);

  if (online && pending === 0 && snapshotLoaded) return null;

  if (!online) {
    return (
      <div
        role="status"
        className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-4 z-40 flex items-center gap-2 rounded-full border border-border bg-surface px-4 py-2 text-sm text-fg-muted shadow-lg md:bottom-6"
      >
        <WifiOff className="h-4 w-4" />
        <span>{t("sync.offline")}</span>
        {pending > 0 && <span className="font-medium">· {t("sync.pending", { count: pending })}</span>}
      </div>
    );
  }

  const sync = async () => {
    setSyncing(true);
    try {
      await flushOutbox();
      toast(t("sync.current"));
    } catch (error) {
      console.error("Offline changes could not be synced.", error);
      toast(t("sync.failed"), "error");
    } finally {
      setSyncing(false);
    }
  };

  return (
    <button
      type="button"
      disabled={syncing}
      onClick={() => void sync()}
      className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-4 z-40 flex items-center gap-2 rounded-full bg-accent px-4 py-2 text-sm font-medium text-accent-fg shadow-lg disabled:opacity-60 md:bottom-6"
      aria-label={t("sync.syncNow")}
    >
      <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
      {t("sync.syncNow")}
    </button>
  );
}
