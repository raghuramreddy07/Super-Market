import { DataTable, Dialog, AddButton, Skeleton, ErrorBox, useFeedback } from '../components/UI';

import { useEffect, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

function statusBadgeClass(inviteStatus) {
  if (inviteStatus === 'ACTIVE') return 'badge-success';
  if (inviteStatus === 'PENDING') return 'badge-info';
  if (inviteStatus === 'EXPIRED') return 'badge-warning';
  return 'badge-danger';
}

export function UsersPage() {
  const [open, toggle] = useState(false);
  const [loading, wait] = useState(true);
  const { notify, confirm } = useFeedback();
  const [busy, working] = useState(false);

  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState([]);
  const [form, setForm] = useState({ fullName: '', email: '', role: 'STAFF' });
  const [error, setError] = useState('');

  async function loadUsers() {
    const data = await apiRequest('/users');
    setUsers(data.users);
  }

  useEffect(() => {
    loadUsers()
      .catch((err) => setError(err.message))
      .finally(() => wait(false));
  }, []);

  async function handleInvite(e) {
    e.preventDefault();
    setError('');

    working(true);
    try {
      const data = await apiRequest('/users', {
        method: 'POST',
        body: form,
      });
      setForm({ fullName: '', email: '', role: 'STAFF' });
      notify(
        `Invited ${data.user.fullName} (${data.user.email}) as ${data.user.role}. They can now sign in with email or Google.`,
      );
      toggle(false);
      await loadUsers();
    } catch (err) {
      setError(err.message);
    } finally {
      working(false);
    }
  }

  async function handleRenew(target) {
    if (!(await confirm('Renew this invitation?'))) return;
    setError('');

    working(true);
    try {
      const data = await apiRequest(`/users/${target.id}/renew-invite`, { method: 'POST' });
      notify(`Invitation renewed for ${data.user.email}.`);
      await loadUsers();
    } catch (err) {
      setError(err.message);
    } finally {
      working(false);
    }
  }

  async function changeRole(target, role) {
    if (!(await confirm(role === "MANAGER" ? `Invite ${target.email} as manager? Access pauses until they sign in again.` : `Change ${target.email} to ${role}?`))) return;
    setError('');

    working(true);
    try {
      await apiRequest(`/users/${target.id}/role`, { method: 'PATCH', body: { role } });
      await loadUsers();
      notify(`Updated ${target.email} to ${role}.`);
    } catch (err) {
      setError(err.message);
    } finally {
      working(false);
    }
  }

  async function toggleStatus(target) {
    if (!(await confirm((target.isActive ? 'Deactivate ' : 'Activate ') + target.email + '?'))) return;
    setError('');

    working(true);
    try {
      await apiRequest(`/users/${target.id}/status`, {
        method: 'PATCH',
        body: { isActive: !target.isActive },
      });
      notify('Account access updated');
      await loadUsers();
    } catch (err) {
      setError(err.message);
    } finally {
      working(false);
    }
  }

  if (loading) return <Skeleton />;
  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h2>Team &amp; invitations</h2>
          <p>Manager access requires signing in again before the invitation expires.</p>
        </div>
        <AddButton
          onClick={() => {
            setError('');
            toggle(true);
          }}
        >
          Invite team member
        </AddButton>
      </div>
      {open ? (
        <Dialog
          drawer
          title={'Invite team member'}
          close={() => {
            setError('');
            toggle(false);
          }}
        >
          <fieldset disabled={busy} className="stack">
            <form className="stack" onSubmit={handleInvite}>
              <div className="grid-3">
                <label>
                  Full Name
                  <input
                    required
                    value={form.fullName}
                    onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                    placeholder="Alex Rivera"
                  />
                </label>
                <label>
                  Email
                  <input
                    type="email"
                    required
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    placeholder="alex@gmail.com"
                  />
                </label>
                <label>
                  Assigned Role
                  <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                    <option value="STAFF">Staff</option>
                    <option value="MANAGER">Manager</option>
                  </select>
                </label>
              </div>
              <div>
                <button type="submit" className="btn btn-primary">
                  Add &amp; Invite Team Member
                </button>
              </div>
            </form>
            <ErrorBox error={error} />
          </fieldset>
        </Dialog>
      ) : (
        <ErrorBox error={error} />
      )}

      <fieldset disabled={busy}>
        <DataTable
          rows={users}
          columns={[
            ['Name', (u) => u.fullName],
            ['Email', (u) => u.email],
            ['Role', (u) => u.role],
            ['Status', (u) => u.inviteStatus],
            ['Expiry / Last login', (u) => u.lastLoginAt || u.inviteExpiresAt],
            ['Actions'],
          ]}
          filters={{ roles: (u) => u.role, statuses: (u) => u.inviteStatus }}
          search="Search users"
        >
          {(u) => (
            <tr key={u.id}>
              <td>
                <strong>{u.fullName}</strong>
              </td>
              <td>{u.email}</td>
              <td>
                {u.id === currentUser.id ? (
                  u.role
                ) : (
                  <select
                    aria-label={`Role for ${u.email}`}
                    value={u.role}
                    onChange={(e) => changeRole(u, e.target.value)}
                  >
                    <option value="STAFF">Staff</option>
                    <option value="MANAGER">Manager</option>
                  </select>
                )}
              </td>
              <td>
                <span className={`badge ${statusBadgeClass(u.inviteStatus)}`}>{u.inviteStatus}</span>
              </td>
              <td style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                {u.inviteAcceptedAt ? (
                  <>Last login: {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : '—'}</>
                ) : u.inviteExpiresAt ? (
                  <>Expires: {new Date(u.inviteExpiresAt).toLocaleString()}</>
                ) : (
                  '—'
                )}
              </td>
              <td>
                <div className="toolbar">
                  {(u.inviteStatus === 'PENDING' || u.inviteStatus === 'EXPIRED') && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => handleRenew(u)}
                    >
                      Renew Invite
                    </button>
                  )}
                  {u.id !== currentUser.id && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => toggleStatus(u)}
                    >
                      {u.isActive ? 'Deactivate' : 'Activate'}
                    </button>
                  )}
                </div>
              </td>
            </tr>
          )}
        </DataTable>
      </fieldset>
    </div>
  );
}
