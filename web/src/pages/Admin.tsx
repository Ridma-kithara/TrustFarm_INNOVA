import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { api, User } from "../api";
import { AlertIcon, CheckIcon, ShieldIcon, UserPlusIcon, UsersIcon } from "../components/Icons";

const EMPTY_FORM = { email: "", name: "", password: "", role: "farmer", farm_id: "1" };

export default function Admin() {
  const [users, setUsers] = useState<User[]>([]);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [formError, setFormError] = useState("");
  const [success, setSuccess] = useState("");

  const load = useCallback(async () => {
    try {
      setUsers(await api.users());
      setError("");
    } catch (e: any) {
      setError(e?.message || "Unable to load users");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const counts = useMemo(
    () => ({
      total: users.length,
      farmers: users.filter((u) => u.role === "farmer").length,
      officers: users.filter((u) => u.role === "officer").length,
      admins: users.filter((u) => u.role === "admin").length,
    }),
    [users]
  );

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFormError("");
    setSuccess("");
    if (!form.name.trim()) return setFormError("Enter a display name.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return setFormError("Enter a valid email address.");
    if (form.password.length < 8) return setFormError("Password must be at least 8 characters.");
    const farmId = form.role === "admin" && !form.farm_id ? null : Number(form.farm_id);
    if (form.role !== "admin" && (!form.farm_id || Number.isNaN(farmId) || (farmId as number) < 1)) {
      return setFormError("Enter a valid farm ID.");
    }
    setBusy(true);
    try {
      await api.createUser({
        email: form.email.trim(),
        name: form.name.trim(),
        password: form.password,
        role: form.role,
        farm_id: form.farm_id ? Number(form.farm_id) : null,
      });
      setSuccess(`${form.name.trim()} was added as ${form.role}.`);
      setForm({ ...EMPTY_FORM });
      await load();
    } catch (err: any) {
      setFormError(err?.message || "Unable to create user");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack admin-layout">
      <section className="page-head">
        <div>
          <p className="page-kicker">Access management</p>
          <h2 className="page-heading">Team &amp; permissions</h2>
          <p className="page-sub">Create accounts for farmers, field officers and administrators.</p>
        </div>
      </section>

      {error && (
        <div className="banner error-banner" role="alert">
          <AlertIcon size={18} />
          <span>{error}</span>
          <button type="button" onClick={load}>Retry</button>
        </div>
      )}

      <section className="metric-grid admin-stats">
        <article className="glass-card metric-card">
          <div className="metric-icon tone-blue"><UsersIcon size={21} /></div>
          <div className="metric-copy"><span>Total accounts</span><strong>{counts.total}</strong><small>Active TrustFarm users</small></div>
        </article>
        <article className="glass-card metric-card">
          <div className="metric-icon tone-green"><ShieldIcon size={21} /></div>
          <div className="metric-copy"><span>Farmers</span><strong>{counts.farmers}</strong><small>Field decision makers</small></div>
        </article>
        <article className="glass-card metric-card">
          <div className="metric-icon tone-violet"><UserPlusIcon size={21} /></div>
          <div className="metric-copy"><span>Officers &amp; admins</span><strong>{counts.officers + counts.admins}</strong><small>{counts.officers} officers · {counts.admins} admins</small></div>
        </article>
      </section>

      <div className="admin-grid">
        <section className="glass-card form-card">
          <header className="table-head">
            <div>
              <p className="page-kicker">New account</p>
              <h3>Create user</h3>
            </div>
            <div className="chart-icon"><UserPlusIcon size={20} /></div>
          </header>

          <form className="admin-form" onSubmit={create}>
            <label className="field">
              <span>Display name</span>
              <div className="input-wrap plain">
                <input
                  placeholder="e.g. Nimal Perera"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  autoComplete="off"
                />
              </div>
            </label>

            <label className="field">
              <span>Email address</span>
              <div className="input-wrap plain">
                <input
                  type="email"
                  placeholder="name@farm.local"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  autoComplete="off"
                />
              </div>
            </label>

            <label className="field">
              <span>Temporary password</span>
              <div className="input-wrap plain">
                <input
                  type="password"
                  placeholder="Minimum 8 characters"
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  autoComplete="new-password"
                />
              </div>
            </label>

            <div className="form-row">
              <label className="field">
                <span>Role</span>
                <div className="input-wrap plain">
                  <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                    <option value="farmer">Farmer</option>
                    <option value="officer">Field officer</option>
                    <option value="admin">Administrator</option>
                  </select>
                </div>
              </label>
              <label className="field">
                <span>Farm ID</span>
                <div className="input-wrap plain">
                  <input
                    type="number"
                    min={1}
                    value={form.farm_id}
                    onChange={(e) => setForm({ ...form, farm_id: e.target.value })}
                    placeholder="1"
                  />
                </div>
              </label>
            </div>

            {formError && (
              <div className="form-error" role="alert">
                <AlertIcon size={17} />
                <span>{formError}</span>
              </div>
            )}
            {success && (
              <div className="form-success" role="status">
                <CheckIcon size={17} />
                <span>{success}</span>
              </div>
            )}

            <button type="submit" className="primary-btn" disabled={busy}>
              {busy ? <span className="spinner" aria-hidden /> : <UserPlusIcon size={18} />}
              {busy ? "Creating account…" : "Create account"}
            </button>
          </form>
        </section>

        <section className="glass-card table-card">
          <header className="table-head">
            <div>
              <p className="page-kicker">Directory</p>
              <h3>Users</h3>
            </div>
            <span className="count-pill">{users.length}</span>
          </header>

          {loading ? (
            <div className="table-loading">{[1, 2, 3].map((i) => <div className="skeleton skeleton-row" key={i} />)}</div>
          ) : users.length === 0 ? (
            <div className="empty-state compact">
              <div className="empty-icon"><UsersIcon size={26} /></div>
              <h3>No accounts yet</h3>
              <p>Create the first account using the form.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr><th>User</th><th>Role</th><th>Farm</th></tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td>
                        <div className="zone-cell">
                          <span className="zone-avatar soft">{(u.name || u.email).slice(0, 1).toUpperCase()}</span>
                          <div><b>{u.name || "—"}</b><small>{u.email}</small></div>
                        </div>
                      </td>
                      <td><span className={`role-badge role-${u.role}`}>{u.role}</span></td>
                      <td>{u.farm_id ?? <span className="muted">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
