"use client";

import { FormEvent, useEffect, useState } from "react";
import { KeyRound, MapPin, Pencil, Plus, ShieldCheck, Trash2, UserCheck, UserX } from "lucide-react";
import { DataTable } from "../../../../components/data-table";
import { FormField } from "../../../../components/form-field";
import { ApiEnvelope, apiFetch, getCachedFirst } from "../../../../lib/api";
import { useAuth } from "../../../../components/auth-context";
import { useApiRecovery } from "../../../../lib/use-api-recovery";
import { useConfirm } from "../../../../components/ui";

type Role = {
  id: string;
  name: string;
};

type ScopeOption = {
  id: string;
  code: string;
  name: string;
};

type UserRow = {
  id: string;
  email: string;
  fullName: string;
  status: string;
  roles: { role: Role }[];
  branchAccesses: { branch: ScopeOption }[];
  farmAccesses: { farm: ScopeOption }[];
  warehouseAccesses: { warehouse: ScopeOption }[];
  productionSiteAccess: { productionSite: ScopeOption }[];
};

type UserForm = {
  email: string;
  fullName: string;
  password: string;
  roleIds: string[];
  branchIds: string[];
  farmIds: string[];
  warehouseIds: string[];
  productionSiteIds: string[];
};

const emptyForm: UserForm = {
  email: "",
  fullName: "",
  password: "",
  roleIds: [],
  branchIds: [],
  farmIds: [],
  warehouseIds: [],
  productionSiteIds: []
};

function scopeNames<T extends Record<string, ScopeOption>>(items: T[] | undefined, key: keyof T) {
  return (items ?? []).map((item) => item[key].code).join(", ") || "-";
}

// A native <select multiple> requires holding Ctrl/Cmd while clicking to
// pick more than one option — a plain click looks and feels identical to a
// single-select, and non-technical users reported it as "seems like I can
// only pick one warehouse" when they simply didn't know the modifier-key
// trick. Checkboxes make multi-selection visible and discoverable.
function CheckboxList({
  options,
  selected,
  onChange,
  emptyLabel
}: {
  options: { id: string; label: string }[];
  selected: string[];
  onChange: (ids: string[]) => void;
  emptyLabel?: string;
}) {
  if (options.length === 0) {
    return <p className="rounded-md border border-line px-3 py-2 text-sm text-ink/45">{emptyLabel ?? "None available"}</p>;
  }
  return (
    <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto rounded-md border border-line p-2">
      {options.map((option) => (
        <label key={option.id} className="flex cursor-pointer items-center gap-2 rounded-md border border-line bg-white px-3 py-1.5 text-sm hover:border-brand/40">
          <input
            type="checkbox"
            checked={selected.includes(option.id)}
            onChange={(event) => onChange(event.target.checked ? [...selected, option.id] : selected.filter((id) => id !== option.id))}
          />
          {option.label}
        </label>
      ))}
    </div>
  );
}

export default function UsersPage() {
  const confirm = useConfirm();
  // H-WEB-4: reset-password and delete render for anyone who can view this
  // page, even without identity.manage — the server independently enforces
  // the real permission on both actions regardless of what the page shows,
  // so this was never a security gap, but a read-only user clicking either
  // button got a confusing failure instead of the button simply not being
  // there.
  const { profile } = useAuth();
  const canManageIdentity = profile?.hasGlobalAccess || (profile?.permissions ?? []).includes("identity.manage");
  const [users, setUsers] = useState<UserRow[]>(() => getCachedFirst<ApiEnvelope<UserRow[]>>("/identity/users")?.data ?? []);
  const [roles, setRoles] = useState<Role[]>([]);
  const [branches, setBranches] = useState<ScopeOption[]>([]);
  const [farms, setFarms] = useState<ScopeOption[]>([]);
  const [warehouses, setWarehouses] = useState<ScopeOption[]>([]);
  const [productionSites, setProductionSites] = useState<ScopeOption[]>([]);
  const [form, setForm] = useState<UserForm>(emptyForm);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [editingRolesFor, setEditingRolesFor] = useState<UserRow | null>(null);
  const [editRoleIds, setEditRoleIds] = useState<string[]>([]);
  const [savingRoles, setSavingRoles] = useState(false);
  const [editingAccessFor, setEditingAccessFor] = useState<UserRow | null>(null);
  const [editAccess, setEditAccess] = useState({ branchIds: [] as string[], farmIds: [] as string[], warehouseIds: [] as string[], productionSiteIds: [] as string[] });
  const [savingAccess, setSavingAccess] = useState(false);
  const [editingUser, setEditingUser] = useState<UserRow | null>(null);
  const [editUserForm, setEditUserForm] = useState({ fullName: "", email: "", phone: "", password: "" });
  const [savingUser, setSavingUser] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [resetPasswordFor, setResetPasswordFor] = useState<UserRow | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingReset, setSavingReset] = useState(false);

  const empty = { data: [] as ScopeOption[] };
  async function load() {
    setError("");
    const [userResponse, roleResponse, branchResponse, farmResponse, warehouseResponse, productionSiteResponse] = await Promise.all([
      apiFetch<ApiEnvelope<UserRow[]>>("/identity/users"),
      apiFetch<ApiEnvelope<Role[]>>("/identity/roles").catch(() => ({ data: [] as Role[] })),
      apiFetch<ApiEnvelope<ScopeOption[]>>("/platform/branches").catch(() => empty),
      apiFetch<ApiEnvelope<ScopeOption[]>>("/platform/farms").catch(() => empty),
      apiFetch<ApiEnvelope<ScopeOption[]>>("/platform/warehouses").catch(() => empty),
      apiFetch<ApiEnvelope<ScopeOption[]>>("/platform/production-sites").catch(() => empty),
    ]);
    const roles = roleResponse.data ?? [];
    setUsers(userResponse.data ?? []);
    setRoles(roles);
    setBranches(branchResponse.data ?? []);
    setFarms(farmResponse.data ?? []);
    setWarehouses(warehouseResponse.data ?? []);
    setProductionSites(productionSiteResponse.data ?? []);
  }

  useEffect(() => {
    load().catch((err) => setError(err instanceof Error ? err.message : "Failed to load users."));
  }, []);

  // Roles/branches/farms/warehouses/production sites are fetched separately
  // from `users` and each silently falls back to [] on failure (see `load`
  // above) — a cold-start hiccup on just one of them used to go unnoticed
  // forever because the old listener here only checked `users.length`.
  useApiRecovery(
    users.length === 0 || roles.length === 0 || branches.length === 0 || farms.length === 0 || warehouses.length === 0 || productionSites.length === 0,
    () => load().catch(() => undefined)
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    setError("");
    // M-BUG: roles used to default to whichever role sorted first
    // alphabetically the moment the roles list loaded — no deliberate click
    // required. Require an explicit selection instead of silently trusting
    // a JS-computed fallback.
    if (form.roleIds.length === 0) {
      setError("Select at least one role for this user.");
      return;
    }
    try {
      await apiFetch("/identity/users", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          branchId: form.branchIds[0],
          farmId: form.farmIds[0],
          warehouseId: form.warehouseIds[0],
          productionSiteId: form.productionSiteIds[0]
        })
      });
      setForm(emptyForm);
      setMessage("User created and access assigned.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create user.");
    }
  }

  async function setStatus(user: UserRow, status: "ACTIVE" | "DEACTIVATED") {
    setError("");
    try {
      await apiFetch(`/identity/users/${user.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status })
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update status.");
    }
  }

  function openEditRoles(user: UserRow) {
    setEditingRolesFor(user);
    setEditRoleIds((user.roles ?? []).map((r) => r.role.id));
  }

  async function saveRoles(e: FormEvent) {
    e.preventDefault();
    if (!editingRolesFor) return;
    setSavingRoles(true);
    setError("");
    try {
      await apiFetch(`/identity/users/${editingRolesFor.id}/roles`, {
        method: "PUT",
        body: JSON.stringify({ roleIds: editRoleIds })
      });
      setMessage(`Roles updated for ${editingRolesFor.fullName}.`);
      setEditingRolesFor(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update roles.");
    } finally {
      setSavingRoles(false);
    }
  }

  function openEditAccess(user: UserRow) {
    setEditingAccessFor(user);
    setEditAccess({
      branchIds: (user.branchAccesses ?? []).map((a) => a.branch.id),
      farmIds: (user.farmAccesses ?? []).map((a) => a.farm.id),
      warehouseIds: (user.warehouseAccesses ?? []).map((a) => a.warehouse.id),
      productionSiteIds: (user.productionSiteAccess ?? []).map((a) => a.productionSite.id)
    });
  }

  async function saveAccess(e: FormEvent) {
    e.preventDefault();
    if (!editingAccessFor) return;
    setSavingAccess(true);
    setError("");
    try {
      await apiFetch(`/identity/users/${editingAccessFor.id}/access`, {
        method: "PUT",
        body: JSON.stringify(editAccess)
      });
      setMessage(`Access updated for ${editingAccessFor.fullName}.`);
      setEditingAccessFor(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update access.");
    } finally {
      setSavingAccess(false);
    }
  }

  function openEditUser(user: UserRow) {
    setEditingUser(user);
    setEditUserForm({ fullName: user.fullName, email: user.email, phone: "", password: "" });
  }

  async function saveUser(e: FormEvent) {
    e.preventDefault();
    if (!editingUser) return;
    setSavingUser(true);
    setError("");
    try {
      const body: Record<string, string> = {
        fullName: editUserForm.fullName,
        email: editUserForm.email
      };
      if (editUserForm.phone) body.phone = editUserForm.phone;
      if (editUserForm.password) body.password = editUserForm.password;
      await apiFetch(`/identity/users/${editingUser.id}`, {
        method: "PUT",
        body: JSON.stringify(body)
      });
      setMessage(`Account updated for ${editUserForm.fullName}.`);
      setEditingUser(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update user.");
    } finally {
      setSavingUser(false);
    }
  }

  function openResetPassword(user: UserRow) {
    setResetPasswordFor(user);
    setNewPassword("");
    setConfirmPassword("");
    setError("");
  }

  async function submitResetPassword(e: FormEvent) {
    e.preventDefault();
    if (!resetPasswordFor) return;
    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    setSavingReset(true);
    setError("");
    try {
      await apiFetch(`/identity/users/${resetPasswordFor.id}/reset-password`, {
        method: "POST",
        body: JSON.stringify({ newPassword })
      });
      setMessage(`Password reset for ${resetPasswordFor.fullName}. All their sessions have been invalidated.`);
      setResetPasswordFor(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset password.");
    } finally {
      setSavingReset(false);
    }
  }

  async function resetTwoFactor(user: UserRow) {
    if (!(await confirm({ title: "Switch off two-step sign-in", message: "Switch off two-step sign-in for " + user.fullName + "? They can set it up again from their profile.", confirmLabel: "Switch off", variant: "danger" }))) return;
    setError("");
    try {
      await apiFetch("/auth/2fa/reset/" + user.id, { method: "POST" });
      setMessage("Two-step sign-in switched off for " + user.fullName + ".");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset two-step sign-in.");
    }
  }

  async function confirmDelete() {
    if (!deleteConfirmId) return;
    setDeleting(true);
    setError("");
    try {
      await apiFetch(`/identity/users/${deleteConfirmId}`, { method: "DELETE" });
      setMessage("User account deleted.");
      setDeleteConfirmId(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete user.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <div className="mb-6">
        <h2 className="text-2xl font-semibold">Users</h2>
        <p className="text-sm text-ink/65">Admin-created accounts, role assignments, and operating access scopes.</p>
      </div>

      <form onSubmit={submit} className="mb-6 grid gap-4 rounded-md border border-line bg-white p-4 shadow-panel xl:grid-cols-4">
        <FormField label="Full name">
          <input className="min-h-11 rounded-md border border-line px-3" value={form.fullName} onChange={(event) => setForm({ ...form, fullName: event.target.value })} required />
        </FormField>
        <FormField label="Email">
          <input className="min-h-11 rounded-md border border-line px-3" type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} required />
        </FormField>
        <FormField label="Temporary password">
          <input className="min-h-11 rounded-md border border-line px-3" type="password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} required minLength={10} />
          <p className="mt-1 text-[11px] text-ink/45">At least 10 characters, with uppercase, lowercase, a number, and a symbol.</p>
        </FormField>
        <FormField label="Roles">
          <CheckboxList
            options={roles.map((role) => ({ id: role.id, label: role.name }))}
            selected={form.roleIds}
            onChange={(roleIds) => setForm({ ...form, roleIds })}
            emptyLabel="No roles found"
          />
        </FormField>
        <FormField label="Branches">
          <CheckboxList
            options={branches.map((branch) => ({ id: branch.id, label: `${branch.code} - ${branch.name}` }))}
            selected={form.branchIds}
            onChange={(branchIds) => setForm({ ...form, branchIds })}
            emptyLabel="No branches found"
          />
        </FormField>
        <FormField label="Farms">
          <CheckboxList
            options={farms.map((farm) => ({ id: farm.id, label: `${farm.code} - ${farm.name}` }))}
            selected={form.farmIds}
            onChange={(farmIds) => setForm({ ...form, farmIds })}
            emptyLabel="No farms found"
          />
        </FormField>
        <FormField label="Warehouses">
          <CheckboxList
            options={warehouses.map((warehouse) => ({ id: warehouse.id, label: `${warehouse.code} - ${warehouse.name}` }))}
            selected={form.warehouseIds}
            onChange={(warehouseIds) => setForm({ ...form, warehouseIds })}
            emptyLabel="No warehouses found"
          />
        </FormField>
        <FormField label="Production sites">
          <CheckboxList
            options={productionSites.map((site) => ({ id: site.id, label: `${site.code} - ${site.name}` }))}
            selected={form.productionSiteIds}
            onChange={(productionSiteIds) => setForm({ ...form, productionSiteIds })}
            emptyLabel="No production sites found"
          />
        </FormField>
        <button className="flex min-h-11 items-center justify-center gap-2 app-button-primary xl:col-span-4">
          <Plus aria-hidden className="h-4 w-4" />
          Create user
        </button>
      </form>

      {message && <p className="mb-4 rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700">{message}</p>}
      {error && <p className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      {editingRolesFor && (
        <form onSubmit={saveRoles} className="mb-4 rounded-md border border-brand/30 bg-brand/5 p-4">
          <p className="mb-3 text-sm font-semibold">Edit roles for <span className="text-brand">{editingRolesFor.fullName}</span></p>
          <div className="mb-3">
            <CheckboxList
              options={roles.map((role) => ({ id: role.id, label: role.name }))}
              selected={editRoleIds}
              onChange={setEditRoleIds}
              emptyLabel="No roles found"
            />
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={savingRoles} className="inline-flex min-h-9 items-center gap-2 app-button-primary disabled:opacity-50">
              <ShieldCheck className="h-4 w-4" />
              {savingRoles ? "Saving…" : "Save roles"}
            </button>
            <button type="button" onClick={() => setEditingRolesFor(null)} className="inline-flex min-h-9 items-center gap-2 rounded-md border border-line px-4 text-sm font-semibold hover:bg-field">
              Cancel
            </button>
          </div>
        </form>
      )}

      {editingAccessFor && (
        <form onSubmit={saveAccess} className="mb-4 rounded-md border border-brand/30 bg-brand/5 p-4">
          <p className="mb-3 text-sm font-semibold">Edit access — <span className="text-brand">{editingAccessFor.fullName}</span></p>
          <div className="mb-3 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <FormField label="Branches">
              <CheckboxList
                options={branches.map((branch) => ({ id: branch.id, label: `${branch.code} - ${branch.name}` }))}
                selected={editAccess.branchIds}
                onChange={(branchIds) => setEditAccess({ ...editAccess, branchIds })}
                emptyLabel="No branches found"
              />
            </FormField>
            <FormField label="Farms">
              <CheckboxList
                options={farms.map((farm) => ({ id: farm.id, label: `${farm.code} - ${farm.name}` }))}
                selected={editAccess.farmIds}
                onChange={(farmIds) => setEditAccess({ ...editAccess, farmIds })}
                emptyLabel="No farms found"
              />
            </FormField>
            <FormField label="Warehouses">
              <CheckboxList
                options={warehouses.map((warehouse) => ({ id: warehouse.id, label: `${warehouse.code} - ${warehouse.name}` }))}
                selected={editAccess.warehouseIds}
                onChange={(warehouseIds) => setEditAccess({ ...editAccess, warehouseIds })}
                emptyLabel="No warehouses found"
              />
            </FormField>
            <FormField label="Production sites">
              <CheckboxList
                options={productionSites.map((site) => ({ id: site.id, label: `${site.code} - ${site.name}` }))}
                selected={editAccess.productionSiteIds}
                onChange={(productionSiteIds) => setEditAccess({ ...editAccess, productionSiteIds })}
                emptyLabel="No production sites found"
              />
            </FormField>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={savingAccess} className="inline-flex min-h-9 items-center gap-2 app-button-primary disabled:opacity-50">
              <MapPin className="h-4 w-4" />
              {savingAccess ? "Saving…" : "Save access"}
            </button>
            <button type="button" onClick={() => setEditingAccessFor(null)} className="inline-flex min-h-9 items-center gap-2 rounded-md border border-line px-4 text-sm font-semibold hover:bg-field">
              Cancel
            </button>
          </div>
        </form>
      )}

      {editingUser && (
        <form onSubmit={saveUser} className="mb-4 rounded-md border border-sky-200 bg-sky-50 p-4">
          <p className="mb-3 text-sm font-semibold">Edit account — <span className="text-brand">{editingUser.fullName}</span></p>
          <div className="mb-3 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <FormField label="Full name">
              <input className="min-h-10 rounded-md border border-line px-3 text-sm" required value={editUserForm.fullName} onChange={(e) => setEditUserForm({ ...editUserForm, fullName: e.target.value })} />
            </FormField>
            <FormField label="Email">
              <input className="min-h-10 rounded-md border border-line px-3 text-sm" type="email" required value={editUserForm.email} onChange={(e) => setEditUserForm({ ...editUserForm, email: e.target.value })} />
            </FormField>
            <FormField label="Phone (optional)">
              <input className="min-h-10 rounded-md border border-line px-3 text-sm" value={editUserForm.phone} onChange={(e) => setEditUserForm({ ...editUserForm, phone: e.target.value })} />
            </FormField>
            <FormField label="New password (optional — leave blank to keep)">
              <input className="min-h-10 rounded-md border border-line px-3 text-sm" type="password" minLength={10} value={editUserForm.password} onChange={(e) => setEditUserForm({ ...editUserForm, password: e.target.value })} />
              <p className="mt-1 text-[11px] text-ink/45">At least 10 characters, with uppercase, lowercase, a number, and a symbol.</p>
            </FormField>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={savingUser} className="inline-flex min-h-9 items-center gap-2 app-button-primary disabled:opacity-50">
              <Pencil className="h-4 w-4" />
              {savingUser ? "Saving…" : "Save changes"}
            </button>
            <button type="button" onClick={() => setEditingUser(null)} className="inline-flex min-h-9 items-center gap-2 rounded-md border border-line px-4 text-sm font-semibold hover:bg-field">
              Cancel
            </button>
          </div>
        </form>
      )}

      {resetPasswordFor && (
        <form onSubmit={submitResetPassword} className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-4">
          <p className="mb-3 text-sm font-semibold">Reset password — <span className="text-amber-700">{resetPasswordFor.fullName}</span></p>
          <p className="mb-3 text-xs text-amber-700">All active sessions for this user will be terminated. They must log in again with the new password.</p>
          <div className="mb-3 grid gap-3 md:grid-cols-2">
            <FormField label="New password">
              <input
                className="min-h-10 rounded-md border border-line px-3 text-sm"
                type="password"
                required
                minLength={10}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
              <p className="mt-1 text-[11px] text-ink/45">At least 10 characters, with uppercase, lowercase, a number, and a symbol.</p>
            </FormField>
            <FormField label="Confirm new password">
              <input
                className="min-h-10 rounded-md border border-line px-3 text-sm"
                type="password"
                required
                minLength={10}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </FormField>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={savingReset} className="inline-flex min-h-9 items-center gap-2 rounded-md bg-amber-600 px-4 text-sm font-semibold text-white disabled:opacity-50 hover:bg-amber-700">
              <KeyRound className="h-4 w-4" />
              {savingReset ? "Resetting…" : "Reset password"}
            </button>
            <button type="button" onClick={() => setResetPasswordFor(null)} className="inline-flex min-h-9 items-center gap-2 rounded-md border border-line px-4 text-sm font-semibold hover:bg-field">
              Cancel
            </button>
          </div>
        </form>
      )}

      {deleteConfirmId && (
        <div className="mb-4 rounded-md border border-red-200 bg-red-50 p-4">
          <p className="mb-3 text-sm font-semibold text-red-800">
            Delete account for <span className="font-bold">{users.find((u) => u.id === deleteConfirmId)?.fullName}</span>? This cannot be undone.
          </p>
          <div className="flex gap-2">
            <button onClick={confirmDelete} disabled={deleting} className="inline-flex min-h-9 items-center gap-2 rounded-md bg-red-600 px-4 text-sm font-semibold text-white disabled:opacity-50 hover:bg-red-700">
              <Trash2 className="h-4 w-4" />
              {deleting ? "Deleting…" : "Yes, delete account"}
            </button>
            <button onClick={() => setDeleteConfirmId(null)} className="inline-flex min-h-9 items-center gap-2 rounded-md border border-line px-4 text-sm font-semibold hover:bg-field">
              Cancel
            </button>
          </div>
        </div>
      )}

      <DataTable
        rows={users}
        empty="No users found"
        columns={[
          { key: "name", label: "Name", render: (row) => row.fullName },
          { key: "email", label: "Email", render: (row) => row.email },
          { key: "roles", label: "Roles", render: (row) => (row.roles ?? []).map((item) => item.role.name).join(", ") || "-" },
          { key: "scope", label: "Scope", render: (row) => `B: ${scopeNames(row.branchAccesses, "branch")} | F: ${scopeNames(row.farmAccesses, "farm")} | W: ${scopeNames(row.warehouseAccesses, "warehouse")}` },
          { key: "status", label: "Status", render: (row) => row.status },
          {
            key: "actions",
            label: "Actions",
            render: (row) => (
              <div className="flex flex-wrap gap-2">
                <button className="inline-flex min-h-9 items-center gap-2 rounded-md border border-sky-200 bg-sky-50 px-3 text-xs font-semibold text-sky-700 hover:bg-sky-100" onClick={() => openEditUser(row)}>
                  <Pencil aria-hidden className="h-4 w-4" />
                  Edit
                </button>
                <button className="inline-flex min-h-9 items-center gap-2 rounded-md border border-brand/30 bg-brand/5 px-3 text-xs font-semibold text-brand hover:bg-brand/10" onClick={() => openEditRoles(row)}>
                  <ShieldCheck aria-hidden className="h-4 w-4" />
                  Roles
                </button>
                {canManageIdentity && (
                  <button className="inline-flex min-h-9 items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 text-xs font-semibold text-emerald-700 hover:bg-emerald-100" onClick={() => openEditAccess(row)}>
                    <MapPin aria-hidden className="h-4 w-4" />
                    Access
                  </button>
                )}
                <button className="inline-flex min-h-9 items-center gap-2 rounded-md border border-line px-3 text-xs font-semibold hover:bg-field" onClick={() => setStatus(row, "ACTIVE")}>
                  <UserCheck aria-hidden className="h-4 w-4" />
                  Activate
                </button>
                <button className="inline-flex min-h-9 items-center gap-2 rounded-md border border-line px-3 text-xs font-semibold hover:bg-field" onClick={() => setStatus(row, "DEACTIVATED")}>
                  <UserX aria-hidden className="h-4 w-4" />
                  Deactivate
                </button>
                {canManageIdentity && (
                  <button className="inline-flex min-h-9 items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 text-xs font-semibold text-amber-700 hover:bg-amber-100" onClick={() => openResetPassword(row)}>
                    <KeyRound aria-hidden className="h-4 w-4" />
                    Reset pwd
                  </button>
                )}
                {canManageIdentity && (
                  <button className="inline-flex min-h-9 items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 text-xs font-semibold text-amber-700 hover:bg-amber-100" onClick={() => void resetTwoFactor(row)}>
                    Reset 2FA
                  </button>
                )}
                {canManageIdentity && (
                  <button className="inline-flex min-h-9 items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 text-xs font-semibold text-red-600 hover:bg-red-100" onClick={() => setDeleteConfirmId(row.id)}>
                    <Trash2 aria-hidden className="h-4 w-4" />
                    Delete
                  </button>
                )}
              </div>
            )
          }
        ]}
      />
    </>
  );
}

