import { Fragment, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { ArrowUp, ChevronDown, Home, LogOut, PanelLeftClose, PanelLeftOpen, PanelRightClose, MessageCircle, Moon, Sun } from "lucide-react";
import { ENTRY_NAV, NAV, firstTab, sectionTab, tabHref, type NavItem } from "@/lib/nav";
import { api } from "@/lib/api";
import { samePageUnder, useBrandId, useBrandPath, useBrands } from "@/hooks/useBrand";
import { useAppStore } from "@/store/app";
import { ADMIN_PAGES, useBrandAccess } from "@/hooks/useBrandAccess";
import { AccountSwitcher } from "./AccountSwitcher";
import { BrandChat } from "../BrandChat";
import { RunJobsButton } from "@/components/run-jobs";
import { cn } from "@/lib/utils";
import { Select } from "../ui/input";
import { NotificationBell } from "../NotificationBell";
import { UserMenu } from "../UserMenu";
import { ErrorBoundary } from "../ui/misc";
import { PanelResizeHandle, usePanelWidth, useViewportWidth } from "../ui/panel-resize";

const ROW = "flex items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-slate-100 dark:hover:bg-slate-800";
const ACTIVE = "bg-slate-100 dark:bg-slate-800 font-medium text-primary";

function MenuDivider() {
  return <hr className="!my-2 border-t" />;
}

/** One menu entry. Sections with sub-pages fold open in place; clicking anywhere on the row folds them. */
function NavEntry({ item, onNavigate }: { item: NavItem; onNavigate: () => void }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const current = sectionTab(pathname, item);
  const inSection = current !== null;
  const [open, setOpen] = useState(inSection);
  useEffect(() => { if (inSection) setOpen(true); }, [inSection]);

  const tabs = item.tabs;
  if (!tabs?.length) {
    return (
      <NavLink to={item.to} end={item.end} onClick={onNavigate} className={({ isActive }) => cn(ROW, isActive && ACTIVE)}>
        <item.icon className="h-4 w-4 shrink-0" /> <span className="truncate">{item.label}</span>
      </NavLink>
    );
  }
  // Opening a section you are not in takes you to its first sub-page; otherwise the row only folds and unfolds.
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !inSection) {
      navigate(tabHref(item, firstTab(item)));
      onNavigate();
    }
  };
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={toggle} className={cn(ROW, "w-full pr-1.5 text-left", inSection && ACTIVE)}>
        <item.icon className="h-4 w-4 shrink-0" /> <span className="min-w-0 flex-1 truncate">{item.label}</span>
        <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform", !open && "-rotate-90")} />
      </button>
      {open && (
        <div className="mt-0.5 ml-5 space-y-0.5 border-l pl-2">
          {tabs.filter((t) => !t.hidden).map((t) => (
            <Link key={t.id} to={tabHref(item, t)} onClick={onNavigate}
              className={cn("block truncate rounded-md px-3 py-1.5 text-sm hover:bg-slate-100 dark:hover:bg-slate-800",
                current === t.id ? "font-medium text-primary" : "text-muted-foreground")}>
              {t.label}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export function AppShell({ entry = false }: { entry?: boolean }) {
  const location = useLocation();
  const { data: brands } = useBrands();
  const brandId = useBrandId();
  const currentBrand = brands?.find(b => b.id === brandId);
  const scopedPath = useBrandPath();
  const setToken = useAppStore((s) => s.setToken);
  const signOut = async () => { try { await api.post("/auth/logout"); } catch { /* session may already be gone */ } setToken(null); };
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const navigate = useNavigate();
  const { canEdit, canManage } = useBrandAccess();
  const user = useAppStore((s) => s.user);
  const accountAdmin = !user || user.role === "admin";
  const menu = entry
    ? ENTRY_NAV.filter(item => accountAdmin || !item.adminOnly)
    : NAV.filter(item => item.to === "/jobs" ? canEdit : canManage || !ADMIN_PAGES.has(item.to));
  const [navOpen, setNavOpen] = useState(false);

  const [navCollapsed, setNavCollapsed] = useState(false);
  const chatOpen = useAppStore(s => s.chatOpen);
  const setChatOpen = useAppStore(s => s.setChatOpen);
  const chatTrigger = useRef<HTMLButtonElement>(null);
  const pageContent = useRef<HTMLDivElement>(null);
  const viewportWidth = useViewportWidth();
  const compact = viewportWidth < 1024;
  // Docked panels share the space around the workspace. Mobile panels overlay it.
  const dockedSpace = viewportWidth - 320;
  const minChatWidth = 280;
  const chatVisible = !entry && currentBrand && chatOpen;
  const sidebar = usePanelWidth("sidebar", {
    defaultWidth: compact ? 256 : 240,
    minWidth: 180,
    maxWidth: compact ? viewportWidth : dockedSpace - (chatVisible ? minChatWidth : 0),
  });
  const chat = usePanelWidth("chat", {
    defaultWidth: !compact && viewportWidth < 1280 ? 352 : 384,
    minWidth: minChatWidth,
    maxWidth: compact ? viewportWidth : Math.max(minChatWidth, dockedSpace - (navCollapsed ? 0 : sidebar.width)),
  });
  const toggleStyle = "relative z-10 rounded-md p-2 text-muted-foreground hover:bg-accent hover:text-foreground";

  const backToRoot = !entry && (
    <Link to="/" data-tooltip="Back to brands" aria-label="Back to brands" onClick={() => setNavOpen(false)}
      className="rounded-md p-1.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <ArrowUp className="h-5 w-5" aria-hidden="true" />
    </Link>
  );

  return (
    <div className="app-shell fixed inset-0 flex overflow-clip">
      {/* Backdrop for the mobile drawer */}
      {navOpen && <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" aria-hidden onClick={() => setNavOpen(false)} />}
      <aside
        style={{ width: sidebar.width }}
        className={cn(
          "shrink-0 border-r bg-white dark:bg-slate-900 flex flex-col h-full",
          "fixed inset-y-0 left-0 z-40 transition-transform duration-200 lg:relative lg:translate-x-0",
          navCollapsed && "lg:hidden",
          navOpen ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <div className="flex items-start gap-2 px-3 py-4">
          <Link to="/" data-tooltip="Home" aria-label="Home" onClick={() => setNavOpen(false)} className="rounded-md py-1.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><Home className="h-5 w-5" /></Link>
          <div className="flex min-w-0 flex-col items-start gap-1.5 [&>div]:max-w-full">
            <Link to="/" data-tooltip="Home" onClick={() => setNavOpen(false)} className="rounded py-0.5 text-lg font-bold tracking-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">GrowOS</Link>
            {entry && <AccountSwitcher />}
          </div>
          <div className="ml-auto flex items-center gap-1">
            <button className="py-1.5 lg:hidden text-muted-foreground hover:text-foreground" aria-label="Close menu" onClick={() => setNavOpen(false)}><PanelLeftClose className="h-4 w-4" /></button>
            {backToRoot}
          </div>
        </div>
        {!entry && <div className="px-3 pt-3 pb-5 border-b">
          <Select aria-label="Current brand" className="w-full" value={brandId} onChange={(e) => {
            if (e.target.value === "__new") navigate("/setup");
            else { const brand = brands?.find((p) => p.id === e.target.value); if (brand) navigate(samePageUnder(brand.slug, location)); }
          }}>
            {brands?.map((p) => <option key={p.id} value={p.id}>{p.brand_name || p.name}</option>)}
            {accountAdmin && <option value="__new">+ New brand…</option>}
          </Select>
        </div>}
        <nav className="flex-1 overflow-y-auto overscroll-y-contain px-2 py-3 space-y-0.5">
          {menu.map(item => {
            const destination = entry ? item : { ...item, to: scopedPath(item.to) };
            const link = <NavEntry item={destination} onNavigate={() => setNavOpen(false)} />;
            return <Fragment key={destination.to}>
              {item.dividerBefore && <MenuDivider />}
              {item.to === "/jobs" ? (
                <div className="flex items-center gap-1 pr-1">
                  <div className="min-w-0 flex-1">
                    {canManage ? link : <span className="flex items-center gap-2 px-3 py-2 text-sm">
                      <item.icon aria-hidden="true" className="h-4 w-4 shrink-0" />{item.label}
                    </span>}
                  </div>
                  <RunJobsButton />
                </div>
              ) : link}
            </Fragment>;
          })}
        </nav>
        <div className="flex items-center gap-1 border-t px-2 py-2 text-muted-foreground">
          <UserMenu />
          <NotificationBell onNavigate={() => setNavOpen(false)} />
          <button className="shrink-0 rounded p-1.5 hover:bg-slate-100 hover:text-foreground dark:hover:bg-slate-800" data-tooltip={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"} aria-label="Toggle dark mode" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>{theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}</button>
          <button className="shrink-0 rounded p-1.5 hover:bg-slate-100 hover:text-foreground dark:hover:bg-slate-800" data-tooltip="Sign out" aria-label="Sign out" onClick={signOut}><LogOut className="h-4 w-4" /></button>
        </div>
        {/* Docked, keep the handle outside the menu so its scrollbar can still be dragged. */}
        {(compact ? navOpen : !navCollapsed) && <PanelResizeHandle panel={sidebar} edge="right" label="Resize menu"
          className="lg:translate-x-full lg:justify-start" />}
      </aside>
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        <header className="flex shrink-0 items-center gap-3 border-b bg-white px-3 py-1 dark:bg-slate-900 lg:hidden">
          <Link to="/" data-tooltip="Home" aria-label="Home" className="rounded-md p-1.5 text-muted-foreground hover:text-foreground"><Home className="h-5 w-5" /></Link>
          <div className="flex min-w-0 flex-col items-start gap-1.5 [&>div]:max-w-full">
            <Link to="/" className="rounded font-bold tracking-tight">GrowOS</Link>
            {entry && <AccountSwitcher />}
          </div>
          <div className="ml-auto flex items-center gap-2">
            <NotificationBell />
            {backToRoot}
          </div>
        </header>
        <main className="workspace min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-y-contain">
          <div className="flow-root w-full max-w-[1500px] p-4 sm:p-6 lg:p-8">
            <button aria-label="Open menu" aria-expanded={navOpen} className={cn(toggleStyle, "float-left mr-2 lg:hidden")} onClick={() => setNavOpen(true)}><PanelLeftOpen className="h-4 w-4" /></button>
            <button aria-label={navCollapsed ? "Open menu" : "Collapse menu"} data-tooltip={navCollapsed ? "Open menu" : "Collapse menu"}
              aria-expanded={!navCollapsed} className={cn(toggleStyle, "float-left mr-2 hidden lg:block")} onClick={() => setNavCollapsed(v => !v)}>
              {navCollapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
            </button>
            {!entry && currentBrand && <button ref={chatTrigger} data-tooltip={chatOpen ? "Collapse brand chat" : "Open brand chat"}
              aria-label={chatOpen ? "Collapse brand chat" : undefined} aria-expanded={chatOpen}
              className={cn(toggleStyle, "float-right ml-2 inline-flex items-center gap-1.5 text-sm font-medium")} onClick={() => setChatOpen(!chatOpen)}>
              {chatOpen ? <PanelRightClose className="h-4 w-4" /> : <><MessageCircle aria-hidden="true" className="h-4 w-4" />Ask</>}
            </button>}
            <div ref={pageContent} className="contents">
              <ErrorBoundary key={location.pathname} search={location.search}>
                <Outlet />
              </ErrorBoundary>
            </div>
          </div>
        </main>
      </div>
      {!entry && currentBrand && <BrandChat key={`${user?.id}:${brandId}`} brand={currentBrand} trigger={chatTrigger}
        pageContent={pageContent} size={chat} compact={compact} />}
    </div>
  );
}
