import { useCallback, useEffect, useState } from 'react';
import { Globe2, Users, ShieldBan, ShieldCheck } from 'lucide-react';
import { apiClient } from '../lib/axios';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import { RoleBadge } from '../components/ui/Badge';
import { LoadingState, ErrorState } from '../components/ui/Feedback';
import { formatDate } from '../lib/format';

export default function SuperAdminPanel() {
  const [regions, setRegions] = useState([]);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    try {
      const [regRes, userRes] = await Promise.all([
        apiClient.get('/admin/super/regions'),
        apiClient.get('/admin/super/users'),
      ]);
      setRegions(regRes.data?.items || []);
      setUsers(userRes.data?.items || []);
      setError('');
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to load governance data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      load();
    }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  const updateParent = async (regionId, parentRegionId) => {
    setBusyId(regionId);
    setMsg('');
    setError('');
    try {
      await apiClient.put(`/admin/super/regions/${regionId}/parent`, {
        parentRegionId: parentRegionId || null,
      });
      setMsg('Region hierarchy updated.');
      load();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not update region hierarchy.');
    } finally {
      setBusyId(null);
    }
  };

  const toggleUserStatus = async (u) => {
    const nextStatus = u.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    setBusyId(u.id);
    setMsg('');
    setError('');
    try {
      await apiClient.patch(`/admin/super/users/${u.id}/status`, { status: nextStatus });
      setMsg(`Account updated to ${nextStatus}.`);
      load();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not update user status.');
    } finally {
      setBusyId(null);
    }
  };

  if (loading) return <LoadingState label="Loading governance console…" />;
  if (error && !regions.length && !users.length) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl dark:text-white">
          Governance console
        </h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          Manage region hierarchy and suspend or reactivate citizen and authority accounts.
        </p>
      </div>

      {msg && (
        <div className="rounded-2xl bg-emerald-50 p-4 text-sm text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
          {msg}
        </div>
      )}
      {error && (
        <div className="rounded-2xl bg-red-50 p-4 text-sm text-red-700 dark:bg-red-900/30 dark:text-red-400">
          {error}
        </div>
      )}

      {/* Regions hierarchy */}
      <Card className="p-6">
        <h2 className="mb-4 flex items-center gap-2 text-sm font-bold text-gray-900 dark:text-white">
          <Globe2 className="h-4 w-4 text-blue-500" /> Regions ({regions.length})
        </h2>
        <div className="space-y-3">
          {regions.map((r) => (
            <div
              key={r.id}
              className="flex flex-col gap-3 rounded-2xl bg-gray-50 p-4 sm:flex-row sm:items-center sm:justify-between dark:bg-slate-800/60"
            >
              <div>
                <p className="font-semibold text-gray-900 dark:text-white">
                  {r.name}{' '}
                  <span className="ml-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-bold text-blue-700 dark:bg-blue-500/10 dark:text-blue-300">
                    {r.type}
                  </span>
                </p>
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  {r.user_count} user{r.user_count === 1 ? '' : 's'} · {r.issue_count} issue
                  {r.issue_count === 1 ? '' : 's'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs font-semibold text-gray-500 dark:text-gray-400">Parent:</label>
                <select
                  aria-label={`Parent region for ${r.name}`}
                  disabled={busyId === r.id}
                  value={r.parent_region_id || ''}
                  onChange={(e) => updateParent(r.id, e.target.value)}
                  className="rounded-xl border-0 bg-white px-3 py-2 text-xs font-semibold text-gray-800 ring-1 ring-gray-200 outline-none focus:ring-2 focus:ring-blue-600 dark:bg-slate-900 dark:text-gray-200 dark:ring-slate-700"
                >
                  <option value="">None (top-level)</option>
                  {regions
                    .filter((other) => other.id !== r.id)
                    .map((other) => (
                      <option key={other.id} value={other.id}>
                        {other.name} ({other.type})
                      </option>
                    ))}
                </select>
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* Account moderation */}
      <Card className="p-6">
        <h2 className="mb-4 flex items-center gap-2 text-sm font-bold text-gray-900 dark:text-white">
          <Users className="h-4 w-4 text-blue-500" /> Accounts ({users.length})
        </h2>
        <div className="space-y-2.5">
          {users.map((u) => (
            <div
              key={u.id}
              className="flex flex-col gap-3 rounded-2xl bg-gray-50 p-4 sm:flex-row sm:items-center sm:justify-between dark:bg-slate-800/60"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-semibold text-gray-900 dark:text-white">
                    {u.name || `Account ${u.id.slice(0, 8)}`}
                  </span>
                  <RoleBadge role={u.role} />
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                      u.status === 'ACTIVE'
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300'
                        : 'bg-red-50 text-red-700 dark:bg-red-500/10 dark:text-red-300'
                    }`}
                  >
                    {u.status}
                  </span>
                </div>
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  {u.region_name || 'Global'} · Joined {formatDate(u.created_at)}
                </p>
              </div>

              {u.role !== 'SUPER_ADMIN' && (
                <Button
                  size="sm"
                  variant={u.status === 'ACTIVE' ? 'danger' : 'success'}
                  icon={u.status === 'ACTIVE' ? ShieldBan : ShieldCheck}
                  loading={busyId === u.id}
                  onClick={() => toggleUserStatus(u)}
                >
                  {u.status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}
                </Button>
              )}
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
