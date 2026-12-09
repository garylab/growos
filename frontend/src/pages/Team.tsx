import { HeaderFilter, useColumnFilters } from "@/components/ui/header-filter";
import { fmtRelative } from "@/lib/time";
import { useAccounts } from "@/components/layout/AccountSwitcher";
import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import type { BatchAction } from "@/components/ui/batch-actions";
import { useId, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Member, type Brand, type User } from "@/lib/api";
import { useBrands } from "@/hooks/useBrand";
import { useAppStore } from "@/store/app";
import { Button } from "@/components/ui/button";
import { CardContent } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Field, Input, PasswordInput, Select } from "@/components/ui/input";
import { SearchBox } from "@/components/ui/search-box";
import { EmptyState, ErrorBox, Loading, PageHeader } from "@/components/ui/misc";
import { Pagination, usePaged } from "@/components/ui/pagination";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { TimeAgo } from "@/components/ui/time";
import { CsvExportButton, type CsvColumn } from "@/components/ui/csv-export";

interface Assignment { brand: Brand; member: Member }
interface AccountRow extends User { assignments: Assignment[] }
const roleLabel = (role: string) => role === "owner" ? "Admin" : role === "editor" ? "Editor" : "Viewer";
const USER_COLUMNS: CsvColumn<AccountRow>[] = [
  { key: "name", label: "Name", value: (r) => r.name }, { key: "email", label: "Email", value: (r) => r.email },
  { key: "brands", label: "Brand access", value: (r) => r.role === "admin" ? "All brands (account administrator)" : r.assignments.map((a) => `${a.brand.brand_name}: ${roleLabel(a.member.role)}`).join("; ") },
  { key: "active", label: "Active", value: (r) => r.is_active },
  { key: "last_login", label: "Last signed in", value: (r) => r.last_login_at },
];

// The stored owner role is presented as brand Admin; it never grants account-wide admin access.
const ROLES = [
  { value: "owner", label: "Admin" },
  { value: "editor", label: "Editor" },
  { value: "viewer", label: "Viewer" },
];
const ROLE_HELP = "Choose a role for each brand. Admin manages that brand and its members; Editor can make changes; Viewer has read-only access.";

function BrandRoleOptions({ brand, value, onChange, disabled = false }: {
  brand: Brand; value: string; onChange: (role: string) => void; disabled?: boolean;
}) {
  const name = useId();
  const label = brand.brand_name || brand.name;
  return <fieldset role="radiogroup" aria-label={`${label} role`} disabled={disabled} className="min-w-0 disabled:opacity-50">
    <legend className="mb-2 text-sm font-medium">{label}</legend>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {[{ value: "", label: "No access" }, ...ROLES].map((role) => (
        <label key={role.value} className={`flex items-center gap-2 py-2 text-sm ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}>
          <input type="radio" name={name} value={role.value} checked={value === role.value}
            onChange={() => onChange(role.value)} className="h-4 w-4 shrink-0 accent-primary" />
          {role.label}
        </label>
      ))}
    </div>
  </fieldset>;
}

export function TeamPage() {
  const { data: brands = [], isLoading: brandsLoading, error: brandsError } = useBrands();
  const me = useAppStore((s) => s.user);
  const qc = useQueryClient();
  const isAdmin = me?.role === "admin" || me == null;
  const { data: users, error: usersError, isLoading: usersLoading } = useQuery({ queryKey: ["users"], queryFn: () => api.get<User[]>("/users"), enabled: isAdmin, retry: false });
  const memberQueries = useQueries({ queries: brands.map((brand) => ({
    queryKey: ["members", brand.id], queryFn: () => api.get<Member[]>(`/brands/${brand.id}/members`),
  })) });
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftRoles, setDraftRoles] = useState<Record<string, string>>({});
  const [userFilter, setUserFilter] = useState("");
  const refresh = () => Promise.all([
    qc.invalidateQueries({ queryKey: ["members"] }), qc.invalidateQueries({ queryKey: ["users"] }),
  ]);
  const saveRoles = useMutation({
    mutationFn: async ({ userId, changes }: { userId: string; changes: { brand: Brand; role: string }[] }) => {
      let saved = 0;
      for (const { brand, role } of changes) {
        try {
          if (role) await api.put<Member>(`/brands/${brand.id}/members/${userId}/role`, { role });
          else await api.delete(`/brands/${brand.id}/members/${userId}`);
          saved++;
        } catch (error) {
          const reason = error instanceof Error ? error.message : "Please try again.";
          throw new Error(`Could not save ${brand.brand_name || brand.name}: ${reason}${saved ? " Earlier changes were saved." : ""}`);
        }
      }
    },
    onSuccess: () => setEditingId(null),
    // Refresh even after a partial failure so retry sends only changes that are still unsaved.
    onSettled: refresh,
  });
  const manageable = brands.filter((_, i) => !memberQueries[i].error && (isAdmin || memberQueries[i].data?.some((m) => m.user_id === me?.id && m.role === "owner")));
  const people = new Map<string, AccountRow>((isAdmin ? users ?? [] : []).map((user) => [user.id, { ...user, assignments: [] }]));
  brands.forEach((brand, i) => memberQueries[i].data?.forEach((member) => {
    if (!people.has(member.user_id)) people.set(member.user_id, {
      id: member.user_id, email: member.email, name: member.name, role: member.user_role,
      is_active: member.is_active, last_login_at: null, must_change_password: false,
      created_at: member.added_at, assignments: [],
    });
    people.get(member.user_id)!.assignments.push({ brand, member });
  }));
  const accounts = [...people.values()];
  const filters = useColumnFilters<AccountRow>();
  const matchedAccounts = accounts.filter((row) => !userFilter || `${row.name ?? ""} ${row.email} ${row.assignments.map((a) => `${a.brand.brand_name} ${roleLabel(a.member.role)}`).join(" ")}`.toLowerCase().includes(userFilter.toLowerCase()));
  const userRows = filters.apply(matchedAccounts, {
    access: row => row.role === "admin" ? "All brands Account administrator" : row.assignments.length
      ? row.assignments.map(a => `${a.brand.brand_name || a.brand.name} ${roleLabel(a.member.role)}`).join(" ") : "No brand access",
    status: row => `${row.is_active ? "healthy" : "disabled"} ${row.must_change_password ? "must change password" : ""}`,
    lastLogin: row => row.last_login_at ? `${row.last_login_at} ${fmtRelative(row.last_login_at)}` : "never",
  });
  const batchActions: BatchAction<AccountRow>[] = isAdmin ? [
    { label: "Disable", allowed: u => !u.is_account_owner && u.id !== me?.id && u.is_active, run: async u => { await api.patch(`/users/${u.id}`, { is_active: false }); await refresh(); } },
    { label: "Enable", allowed: u => !u.is_account_owner && u.id !== me?.id && !u.is_active, run: async u => { await api.patch(`/users/${u.id}`, { is_active: true }); await refresh(); } },
    { label: "Delete", confirm: true, allowed: u => !u.is_account_owner && u.id !== me?.id, run: async u => { await api.delete(`/users/${u.id}`); await refresh(); } },
  ] : [];
  for (const brand of manageable) {
    for (const role of [...ROLES, { value: "", label: "Remove access" }]) {
      batchActions.push({
        label: `${brand.slug} · ${role.label}`,
        confirm: true,
        allowed: u => u.id !== me?.id && u.role !== "admin" &&
          (u.assignments.find(a => a.brand.id === brand.id)?.member.role ?? "") !== role.value,
        run: u => saveRoles.mutateAsync({ userId: u.id, changes: [{ brand, role: role.value }] }),
      });
    }
  }
  const pagedUsers = usePaged(userRows);
  const editing = accounts.find((user) => user.id === editingId);
  const roleChanges = editing ? manageable.flatMap((brand) => {
    const current = editing.assignments.find((a) => a.brand.id === brand.id)?.member.role ?? "";
    const role = draftRoles[brand.id] ?? current;
    return role === current ? [] : [{ brand, role }];
  }) : [];
  if (brandsLoading || usersLoading || memberQueries.some((q) => q.isLoading)) return <Loading />;
  return (
    <div>
      <PageHeader title="Team"
        actions={isAdmin ? <Button onClick={() => setAdding(true)}>Add</Button> : undefined} />
      <ErrorBox error={brandsError || usersError || memberQueries.find((q) => q.error)?.error} />
      <section><RowSelection rows={userRows} rowKey={r => r.id}><CardContent>
        <div className="mb-3 flex justify-end"><CsvExportButton filename="accounts.csv" actions={batchActions} rows={userRows} columns={USER_COLUMNS} /></div>
        {!accounts.length ? <EmptyState title="No people yet">{isAdmin ? "Add a person and choose which brands they can access." : "People from your brands will appear here."}</EmptyState> : (
          <Table>
            <THead><TR><TH className="w-10"><SelectAllRows /></TH><TH>Person <HeaderFilter column="Person" active={!!userFilter} onClear={() => setUserFilter("")}>
              <SearchBox placeholder="Filter people or brands…" value={userFilter} onSearch={setUserFilter} />
            </HeaderFilter></TH><TH>Brand access {filters.control("access", "Brand access")}</TH>
            <TH>Status {filters.control("status", "Status")}</TH><TH>Last signed in {filters.control("lastLogin", "Last signed in")}</TH><TH /></TR></THead>
            <TBody>{!userRows.length && <TR><TD colSpan={6} className="text-center text-muted-foreground">No matching people.</TD></TR>}
              {pagedUsers.items.map((user) => <UserRow key={user.id} user={user} isMe={me?.id === user.id} isAdmin={isAdmin}
              canManageAccess={manageable.length > 0 && user.id !== me?.id && user.role !== "admin"}
              onManageAccess={() => {
                saveRoles.reset();
                setDraftRoles(Object.fromEntries(brands.map((brand) => [brand.id, user.assignments.find((a) => a.brand.id === brand.id)?.member.role ?? ""])));
                setEditingId(user.id);
              }} />)}</TBody>
          </Table>
        )}
        <Pagination state={pagedUsers} label="people" />
      </CardContent></RowSelection></section>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent title="Add a person">
          <NewUserForm brands={brands} onDone={() => { setAdding(false); refresh(); }} />
        </DialogContent>
      </Dialog>
      <Dialog open={!!editing} onOpenChange={(open) => { if (!open && !saveRoles.isPending) setEditingId(null); }}>
        <DialogContent title={`Brand access · ${editing?.name || editing?.email || ""}`} description={ROLE_HELP}>
          <form className="space-y-3" onSubmit={(e) => {
            e.preventDefault();
            if (editing && roleChanges.length && !saveRoles.isPending) saveRoles.mutate({ userId: editing.id, changes: roleChanges });
          }}>
            {editing && brands.map((brand) => (
              <BrandRoleOptions key={brand.id} brand={brand}
                value={draftRoles[brand.id] ?? editing.assignments.find((a) => a.brand.id === brand.id)?.member.role ?? ""}
                disabled={saveRoles.isPending || !manageable.some((p) => p.id === brand.id)}
                onChange={(role) => setDraftRoles((current) => ({ ...current, [brand.id]: role }))} />
            ))}
            <ErrorBox error={saveRoles.error} />
            <div className="flex gap-2">
              <Button type="button" variant="outline" disabled={saveRoles.isPending} onClick={() => setEditingId(null)}>Cancel</Button>
              <Button type="submit" disabled={saveRoles.isPending || !roleChanges.length}>{saveRoles.isPending ? "Saving…" : "Save"}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function UserRow({ user, isMe, isAdmin, canManageAccess, onManageAccess }: {
  user: AccountRow; isMe: boolean; isAdmin: boolean; canManageAccess: boolean; onManageAccess: () => void;
}) {
  const qc = useQueryClient();
  const refresh = () => { qc.invalidateQueries({ queryKey: ["users"] }); qc.invalidateQueries({ queryKey: ["members"] }); };
  const update = useMutation({ mutationFn: (b: Record<string, unknown>) => api.patch<User>(`/users/${user.id}`, b), onSuccess: refresh });
  const del = useMutation({ mutationFn: () => api.delete(`/users/${user.id}`), onSuccess: refresh });
  return (
    <TR><TD><SelectRow row={user} label={user.email} /></TD>
      <TD><div className="font-medium">{user.name || user.email}{isMe && <span className="text-xs text-muted-foreground"> (you)</span>}</div><div className="text-xs text-muted-foreground">{user.email}</div></TD>
      <TD>
        {user.role === "admin" ? <Badge variant="info">All brands · Account administrator</Badge> : user.assignments.length ? (
          <div className="space-y-1">{user.assignments.map(({ brand, member }) => <div key={brand.id} className="flex items-center gap-2 text-sm"><span>{brand.brand_name || brand.name}</span><Badge variant="muted">{roleLabel(member.role)}</Badge></div>)}</div>
        ) : <span className="text-sm text-muted-foreground">No brand access</span>}
        {canManageAccess && <Button size="sm" variant="ghost" className="mt-1" onClick={onManageAccess}>Manage access</Button>}
      </TD>
      <TD><StatusBadge status={user.is_active ? "healthy" : "disabled"} />{user.must_change_password && <Badge variant="warning" className="ml-1">must change password</Badge>}</TD>
      <TD className="text-xs text-muted-foreground"><TimeAgo value={user.last_login_at} fallback="never" /></TD>
      <TD className="text-right whitespace-nowrap">
        {isAdmin ? (
          <>
            {!isMe && !user.is_account_owner && <Button size="sm" variant="ghost" onClick={() => update.mutate({ is_active: !user.is_active })}>{user.is_active ? "Disable" : "Enable"}</Button>}
            {!isMe && !user.is_account_owner && <Button size="sm" variant="ghost" onClick={() => { if (confirm(`Remove ${user.email} from this account?`)) del.mutate(); }}>Delete</Button>}
          </>
        ) : null}
        <ErrorBox error={update.error || del.error} />
      </TD>
    </TR>
  );
}

function NewUserForm({ brands, onDone }: { brands: Brand[]; onDone: () => void }) {
  const { data: accounts } = useAccounts();
  const canSetPassword = accounts?.find(a => a.is_own)?.can_provision_password ?? true;
  const [form, setForm] = useState({ email: "", password: "", name: "", role: "member", must_change_password: true });
  const [roles, setRoles] = useState<Record<string, string>>({});
  const create = useMutation({ mutationFn: () => api.post<User>("/users", {
    ...form, password: form.password || undefined, brand_assignments: form.role === "admin" ? [] : Object.entries(roles).filter(([, role]) => role).map(([brand_id, role]) => ({ brand_id, role })),
  }), onSuccess: onDone });
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
      <Field label="Email"><Input aria-label="Email" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
      <Field label="Name"><Input aria-label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
      {canSetPassword && <Field label="Temporary password" help="Leave blank for someone who already has a login.">
        <PasswordInput aria-label="Temporary password" minLength={8} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
      </Field>}
      <Field label="Account role">
        <Select aria-label="Account role" value={form.role} onChange={e => setForm({ ...form, role: e.target.value })}>
          <option value="member">Member</option>
          <option value="admin">Account administrator</option>
        </Select>
      </Field>
      {form.role === "admin" ? (
        <p className="text-sm text-muted-foreground">Account administrators can manage people, integrations, and all current and future brands.</p>
      ) : <fieldset className="space-y-3 rounded-md border p-3">
        <legend className="px-1 text-sm font-medium">Brand access</legend>
        <p className="text-xs text-muted-foreground">{brands.length ? ROLE_HELP : "You can assign brand access after adding a brand."}</p>
        {brands.map((brand) => <BrandRoleOptions key={brand.id} brand={brand} value={roles[brand.id] ?? ""}
          onChange={(role) => setRoles({ ...roles, [brand.id]: role })} />)}
      </fieldset>}
      {canSetPassword && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.must_change_password} onChange={(e) => setForm({ ...form, must_change_password: e.target.checked })} /> Ask them to change the password at first sign-in</label>}
      <ErrorBox error={create.error} />
      <Button type="submit" disabled={create.isPending}>Add</Button>
    </form>
  );
}
