import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { Bell, Brain, CalendarClock, CheckCircle2, CheckSquare, House, LogOut, RefreshCw, type LucideIcon, MessageSquare, NotebookPen, Settings, Webhook, WifiOff, ChartNoAxesCombined, FolderKanban, ListChecks, Wallet, CalendarRange, Ellipsis, BookOpen } from "lucide-react";
import { ErrorBoundary } from "./ErrorBoundary";
import { Logo } from "./Logo";
import { Dialog } from "./ui";
import { NotificationCenter } from "./NotificationCenter";
import { useKeyboardOpenFlag } from "../hooks/keyboard";
import { usePageTitle } from "../hooks/pageTitle";
import { useSession } from "../hooks/session";
import { useNotifications, useSettings } from "../hooks/queries";
import { cn } from "../lib/utils";
import { type MessageKey, useI18n } from "../lib/i18n";
import { getMeta, localStoreAvailable, pendingMutations } from "../lib/local-store";

type NavKey = Extract<MessageKey, `nav.${string}`> | "IELTS Coach";
type Page = { to: string; label: NavKey; icon: LucideIcon };
type Area = { label: NavKey; icon: LucideIcon; pages: Page[] };

// Six areas in the menu; an area's pages are tabs across the top of the screen.
const AREAS: Area[] = [
  { label: "nav.today", icon: House, pages: [{ to: "/today", label: "nav.today", icon: House }] },
  { label: "nav.chat", icon: MessageSquare, pages: [{ to: "/chat", label: "nav.chat", icon: MessageSquare }] },
  { label: "nav.plan", icon: CheckSquare, pages: [
    { to: "/tasks", label: "nav.tasks", icon: CheckSquare },
    { to: "/week", label: "nav.week", icon: CalendarRange },
    { to: "/planner", label: "nav.planner", icon: CalendarRange },
    { to: "/projects", label: "nav.projects", icon: FolderKanban },
    { to: "/automations", label: "nav.automations", icon: CalendarClock },
  ] },
  { label: "nav.library", icon: NotebookPen, pages: [
    { to: "/notes", label: "nav.notes", icon: NotebookPen },
    { to: "/memory", label: "nav.memory", icon: Brain },
  ] },
  { label: "nav.life", icon: ListChecks, pages: [
    { to: "/finance", label: "nav.finance", icon: Wallet },
    { to: "/ielts", label: "IELTS Coach", icon: BookOpen },
    { to: "/bucket-list", label: "nav.bucketList", icon: ListChecks },
  ] },
  { label: "nav.insights", icon: ChartNoAxesCombined, pages: [
    { to: "/reports", label: "nav.reports", icon: ChartNoAxesCombined },
    { to: "/events", label: "nav.events", icon: Webhook },
  ] },
];
const NAV = AREAS.flatMap((area) => area.pages);
// Phones show four areas and keep the other two behind "More".
const TABS = AREAS.slice(0, 4);
const OVERFLOW = AREAS.slice(4);
const inArea = (area: Area, path: string) => area.pages.some((page) => path.startsWith(page.to));
const sideClass = (active: boolean) =>
  cn("flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors", active ? "bg-surface text-fg shadow-sm ring-1 ring-border" : "text-fg-muted hover:bg-muted hover:text-fg");

const tabClass = (active: boolean) =>
  cn("flex h-14 min-w-0 flex-col items-center justify-center gap-1 px-1 text-[11px] font-medium", active ? "text-accent" : "text-fg-subtle");

export function AppShell() {
  const { t } = useI18n();
  const { logout } = useSession();
  const settings = useSettings();
  const notifications = useNotifications();
  const [notifOpen, setNotifOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  useKeyboardOpenFlag();
  const location = useLocation();
  const navigate = useNavigate();
  // A clicked notification asks this window to open the conversation it is about.
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === "talorys.navigate" && typeof event.data.path === "string") navigate(event.data.path);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [navigate]);
  // Close the sheet after any navigation, including the browser's back button.
  useEffect(() => setMoreOpen(false), [location.pathname]);
  const inOverflow = OVERFLOW.some((area) => inArea(area, location.pathname));
  const area = AREAS.find((item) => inArea(item, location.pathname));
  const name = (label: NavKey) => (label === "IELTS Coach" ? label : t(label));
  const unread = notifications.data?.unread ?? 0;
  const agentName = settings.data?.agentName ?? "Talorys";
  const isChat = location.pathname.startsWith("/chat");
  // Chat titles itself after the open conversation.
  const section = location.pathname.startsWith("/settings") ? "nav.settings" : NAV.find((n) => location.pathname.startsWith(n.to))?.label;
  usePageTitle(isChat || !section ? null : section === "IELTS Coach" ? section : t(section));

  const bell = (
    <button type="button"
      onClick={() => setNotifOpen(true)}
      className="relative rounded-lg p-2 text-fg-muted transition-colors hover:bg-muted hover:text-fg"
      aria-label={unread ? t("notifications.titleUnread", { count: unread }) : t("notifications.title")}
    >
      <Bell className="h-[18px] w-[18px]" />
      {unread > 0 && (
        <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-accent-fg">
          {unread > 9 ? "9+" : unread}
        </span>
      )}
    </button>
  );

  return (
    <div className="flex h-full">
      {/* Desktop sidebar */}
      <aside className="hidden w-60 shrink-0 flex-col border-r border-border bg-subtle md:flex">
        <div className="flex h-14 items-center justify-between px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <Logo />
            <span className="truncate text-[15px] font-semibold tracking-tight">{agentName}</span>
          </div>
          <SyncStatus />
          {bell}
        </div>
        <nav className="flex-1 space-y-0.5 px-3 py-2" aria-label={t("nav.main")}>
          {AREAS.map((item) => (
            <Link key={item.label} to={item.pages[0]!.to} aria-current={item === area ? "page" : undefined} className={sideClass(item === area)}>
              <item.icon className="h-4 w-4" />
              {name(item.label)}
            </Link>
          ))}
        </nav>
        <div className="space-y-0.5 border-t border-border px-3 py-3">
          <NavLink
            to="/settings"
            className={({ isActive }) =>
              cn(
                "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                isActive ? "bg-surface text-fg shadow-sm ring-1 ring-border" : "text-fg-muted hover:bg-muted hover:text-fg",
              )
            }
          >
            <Settings className="h-4 w-4" />
            {t("nav.settings")}
          </NavLink>
          <button type="button"
            onClick={() => void logout()}
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-fg-muted transition-colors hover:bg-muted hover:text-fg"
          >
            <LogOut className="h-4 w-4" />
            {t("nav.lock")}
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile top bar */}
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-border bg-surface/80 px-4 backdrop-blur md:hidden">
          <div className="flex items-center gap-2">
            <Logo className="h-6 w-6" />
            <span className="font-semibold tracking-tight">{agentName}</span>
            <SyncStatus compact />
          </div>
          <div className="flex items-center">
            {bell}
            <NavLink to="/settings" className="rounded-lg p-2 text-fg-muted hover:bg-muted" aria-label={t("nav.settings")}>
              <Settings className="h-[18px] w-[18px]" />
            </NavLink>
          </div>
        </header>

        {area && area.pages.length > 1 && (
          <nav aria-label={name(area.label)} className="flex shrink-0 gap-1 overflow-x-auto border-b border-border bg-surface px-3 md:px-6">
            {area.pages.map((page) => (
              <NavLink key={page.to} to={page.to} className={({ isActive }) => cn("-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium", isActive ? "border-accent text-fg" : "border-transparent text-fg-muted hover:text-fg")}>
                {name(page.label)}
              </NavLink>
            ))}
          </nav>
        )}

        <main className={cn("min-h-0 flex-1", isChat ? "overflow-hidden" : "overflow-y-auto pb-[calc(4rem+env(safe-area-inset-bottom))] md:pb-0")}>
          <ErrorBoundary resetKey={location.pathname}>
            <Outlet />
          </ErrorBoundary>
        </main>

        {/* Mobile bottom navigation */}
        <nav
          aria-label={t("nav.main")}
          className="mobile-nav fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
        >
          {TABS.map((item) => (
            <Link key={item.label} to={item.pages[0]!.to} aria-current={item === area ? "page" : undefined} className={tabClass(item === area)}>
              <item.icon className="h-5 w-5" />
              <span className="max-w-full truncate">{name(item.label)}</span>
            </Link>
          ))}
          <button type="button" aria-haspopup="dialog" aria-expanded={moreOpen} onClick={() => setMoreOpen(true)} className={tabClass(inOverflow || moreOpen)}>
            <Ellipsis className="h-5 w-5" />
            <span className="max-w-full truncate">{t("nav.more")}</span>
          </button>
        </nav>
      </div>

      <Dialog sheet open={moreOpen} onClose={() => setMoreOpen(false)} title={t("nav.more")}>
        <nav aria-label={t("nav.more")} className="space-y-4">
          {OVERFLOW.map((group) => (
            <div key={group.label}>
              <h3 className="mb-2 text-sm font-semibold">{name(group.label)}</h3>
              <div className="grid grid-cols-3 gap-2">
                {group.pages.map(({ to, label, icon: Icon }) => (
                  <NavLink key={to} to={to} onClick={() => setMoreOpen(false)} className={({ isActive }) => cn("flex min-h-20 flex-col items-center justify-center gap-2 rounded-lg px-1 text-center text-xs font-medium", isActive ? "bg-muted text-accent" : "text-fg-muted hover:bg-muted")}>
                    <Icon className="h-5 w-5" />
                    {name(label)}
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>
      </Dialog>

      <NotificationCenter open={notifOpen} onClose={() => setNotifOpen(false)} />
    </div>
  );
}

function SyncStatus({ compact = false }: { compact?: boolean }) {
  const { t } = useI18n();
  const [online, setOnline] = useState(typeof navigator === "undefined" || navigator.onLine);
  const [pending, setPending] = useState(0);
  const [snapshotLoaded, setSnapshotLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      if (!localStoreAvailable()) return;
      try {
        const records = await pendingMutations();
        const loaded = await getMeta<boolean>("snapshot-loaded");
        if (active) {
          setPending(records.length);
          setSnapshotLoaded(loaded === true);
        }
      } catch (error) {
        console.error("Could not read local sync status.", error);
      }
    };
    const updateOnline = () => setOnline(navigator.onLine);
    void refresh();
    window.addEventListener("online", updateOnline);
    window.addEventListener("offline", updateOnline);
    window.addEventListener("talorys:sync", refresh);
    return () => {
      active = false;
      window.removeEventListener("online", updateOnline);
      window.removeEventListener("offline", updateOnline);
      window.removeEventListener("talorys:sync", refresh);
    };
  }, []);

  const label = !online
    ? t("sync.offline")
    : pending
      ? t("sync.pending", { count: pending })
      : snapshotLoaded
        ? t("sync.current")
        : t("sync.notYet");
  return (
    <span
      role="status"
      aria-live="polite"
      title={label}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[10px] font-medium",
        !online
          ? "border-warning/30 bg-warning-soft text-warning"
          : pending
            ? "border-border bg-surface text-fg-muted"
            : "border-border text-fg-muted",
        compact ? "max-w-28 truncate md:hidden" : "hidden max-w-48 truncate text-xs md:inline-flex",
      )}
    >
      {!online ? <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden /> : pending ? <RefreshCw className="h-3.5 w-3.5 shrink-0" aria-hidden /> : snapshotLoaded ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden /> : null}
      <span className="truncate">{label}</span>
    </span>
  );
}
