import { Link, Navigate, Outlet, Route, Routes, useLocation, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useAccounts } from "@/components/layout/AccountSwitcher";
import { AppShell } from "@/components/layout/AppShell";
import { useAppStore } from "@/store/app";
import { ChangePassword, Login } from "@/pages/Login";
import { TeamPage } from "@/pages/Team";
import { BrandsPage } from "@/pages/Brands";
import { Setup } from "@/pages/Setup";
import { Overview } from "@/pages/Overview";
import { PlanPage, PlanItemPage } from "@/pages/Plan";
import { SeoPage } from "@/pages/Seo";
import { AIVisibilityPage } from "@/pages/AIVisibility";
import { BrandPage } from "@/pages/Brand";
import { CompetitorsPage } from "@/pages/Competitors";
import { ActionsPage } from "@/pages/Actions";
import { CredentialsPage } from "@/pages/Credentials";
import { IntegrationsPage } from "@/pages/Integrations";
import { SettingsPage } from "@/pages/Settings";
import { JobsPage } from "@/pages/Jobs";
import { AccountPage } from "@/pages/Account";
import { NotificationsPage } from "@/pages/Notifications";
import { ProfilePage } from "@/pages/Profile";
import { brandPath, useBrandPath, useBrands } from "@/hooks/useBrand";
import { useBrandAccess } from "@/hooks/useBrandAccess";
import { EmptyState, Loading } from "@/components/ui/misc";
import { useEffect, useState } from "react";

/** Reads the one-time token (or error) that the "Sign in with Google" callback leaves in the URL fragment. */
function useGoogleAuthRedirect() {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!window.location.hash.startsWith("#gauth")) return;
    const params = new URLSearchParams(window.location.hash.slice(1));
    const token = params.get("gauth");
    const err = params.get("gauth_error");
    history.replaceState(null, "", window.location.pathname + window.location.search);
    if (token) {
      useAppStore.getState().setToken(token);
      fetch("/api/auth/me", { headers: { "X-Auth-Token": token } })
        .then((r) => (r.ok ? r.json() : null))
        .then((u) => u && useAppStore.getState().setUser(u))
        .catch(() => {});
    } else if (err) {
      setError(err);
    }
  }, []);
  return error;
}

export default function App() {
  const token = useAppStore((s) => s.token);
  const theme = useAppStore((s) => s.theme);
  useEffect(() => { document.documentElement.classList.toggle("dark", theme === "dark"); }, [theme]);
  const user = useAppStore((s) => s.user);
  const googleError = useGoogleAuthRedirect();
  const { data: meta, isLoading } = useQuery({ queryKey: ["meta"], queryFn: async () => (await fetch("/api/meta")).json() as Promise<{ auth_required: boolean }> });
  if (isLoading) return <Loading />;
  if (meta?.auth_required && !token) return <Login googleError={googleError} />;
  if (user?.must_change_password) return <ChangePassword />;
  return <Gate />;
}

function Gate() {
  const { data: accounts } = useAccounts();
  const selected = useAppStore(s => s.accountId);
  const user = useAppStore(s => s.user);
  useEffect(() => {
    if (!accounts?.length || !user) return;
    const active = accounts.find(a => a.id === selected);
    const own = accounts.find(a => a.is_own);
    if (selected && !active && own) {
      useAppStore.getState().selectAccount(own.id, own.role);
      window.location.replace("/");
    } else if ((active || own)?.role && user.role !== (active || own)!.role) {
      useAppStore.getState().setUser({ ...user, role: (active || own)!.role });
    }
  }, [accounts, selected, user]);
  return (
    <Routes>
      <Route element={<AppShell entry />}>
        <Route index element={<BrandsPage />} />
        <Route path="/team" element={<TeamPage />} />
        <Route element={<AccountAdminOnly />}>
          <Route path="/setup" element={<Setup />} />
          <Route path="/integrations" element={<IntegrationsPage section="settings" key="settings" />} />
          <Route path="/integrations/connections" element={<IntegrationsPage section="connections" key="connections" />} />
          <Route path="/integrations/credentials" element={<CredentialsPage />} />
        </Route>
        <Route path="/account/notifications" element={<NotificationsPage />} />
        <Route path="/account" element={<AccountPage />} />
        <Route path="/profile" element={<ProfilePage />} />
      </Route>
      <Route path="/:brandSlug" element={<BrandGate />}>
        <Route index element={<Navigate to="overview" replace />} />
        <Route path="overview" element={<Overview />} />
        <Route path="plan" element={<PlanPage />} />
        <Route path="plan/:itemId" element={<PlanItemPage />} />
        <Route path="scorecard" element={<Navigate to="../overview" replace />} />
        <Route path="seo/:tab?/:view?" element={<SeoPage />} />
        <Route path="geo/:tab?" element={<AIVisibilityPage />} />
        <Route path="brand/:tab?" element={<BrandPage />} />
        <Route path="competitors/:tab?" element={<CompetitorsPage />} />
        <Route path="results" element={<ActionsPage />} />
        <Route path="actions" element={<Navigate to="../results" replace />} />
        <Route element={<BrandAdminOnly />}>
          <Route path="jobs" element={<JobsPage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>
        <Route path="integrations" element={<Navigate to="/integrations" replace />} />
        <Route path="team" element={<Navigate to="/team" replace />} />
        <Route path="profile" element={<Navigate to="/profile" replace />} />
        <Route path="*" element={<Navigate to="../overview" replace />} />
      </Route>
    </Routes>
  );
}

function AccountAdminOnly() {
  const user = useAppStore((s) => s.user);
  return !user || user.role === "admin" ? <Outlet /> : <Navigate to="/" replace />;
}

function BrandAdminOnly() {
  const { canManage, isLoading } = useBrandAccess();
  const path = useBrandPath();
  if (isLoading) return <Loading />;
  return canManage ? <Outlet /> : <Navigate to={path("/overview")} replace />;
}

const LEGACY_SECTIONS = new Set(["overview", "plan", "scorecard", "seo", "geo", "brand", "competitors", "results", "actions", "jobs", "settings"]);

function BrandGate() {
  const { brandSlug } = useParams();
  const location = useLocation();
  const { data: brands, isLoading, error } = useBrands();
  const rememberedId = useAppStore((s) => s.brandId);
  const setBrandId = useAppStore((s) => s.setBrandId);
  const brand = brands?.find((p) => p.slug === brandSlug);
  useEffect(() => { if (brand) setBrandId(brand.id); }, [brand?.id, setBrandId]);
  if (isLoading) return <Loading />;
  if (error) return <div className="p-8">Cannot reach the API: {(error as Error).message}</div>;
  if (!brand) {
    // Old bookmarks keep their sub-page and query string; unknown brands never select an unrelated brand.
    const previous = brands?.find((p) => p.id === rememberedId) ?? brands?.[0];
    if (previous && LEGACY_SECTIONS.has(brandSlug ?? "")) {
      const path = location.pathname.replace(/^\/(overview|scorecard)(?=\/|$)/, "/overview").replace(/^\/actions(?=\/|$)/, "/results");
      return <Navigate to={brandPath(previous.slug, path) + location.search + location.hash} replace />;
    }
    return <div className="p-8"><EmptyState title="Brand not found">This brand is unavailable or you do not have access. <Link to="/" className="text-primary underline">Back to brands</Link></EmptyState></div>;
  }
  return <AppShell key={brand.id} />;
}
