import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { apiRequest } from '../api/client.js';
import { DataTable, ErrorBox, Skeleton, Stat, useFeedback } from '../components/UI';
import { useAuth } from '../context/AuthContext.jsx';

const STATUS_BADGE_CLASS = {
  SAFE: 'badge-success',
  EXPIRING_SOON: 'badge-info',
  URGENT: 'badge-warning',
  EXPIRES_TODAY: 'badge-danger',
  EXPIRED: 'badge-danger',
};

const STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'DUE', label: 'Today through 30 days' },
  { value: 'EXPIRED', label: 'Expired' },
  { value: 'EXPIRES_TODAY', label: 'Expires today' },
  { value: 'URGENT', label: 'Urgent (1–7 days)' },
  { value: 'EXPIRING_SOON', label: 'Expiring soon (8–30 days)' },
  { value: 'SAFE', label: 'Safe (>30 days)' },
];

export function ExpiryPage() {
  const { user } = useAuth();
  const isManager = user.role === 'MANAGER';
  const { notify } = useFeedback();
  const [params, setParams] = useSearchParams();
  const highlightedId = params.get('highlight') || '';

  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [includeExhausted, setIncludeExhausted] = useState(false);
  const [statusFilter, setStatusFilter] = useState(params.get('status') || '');
  const [referenceDate, setReferenceDate] = useState('');
  const [summary, setSummary] = useState({
    totalTracked: 0,
    safe: 0,
    expiringSoon: 0,
    urgent: 0,
    expiresToday: 0,
    expired: 0,
  });
  const [items, setItems] = useState([]);
  const [error, setError] = useState('');

  async function loadExpiry() {
    setError('');
    const qs = new URLSearchParams();
    if (includeExhausted || highlightedId) qs.set('includeExhausted', 'true');
    const data = await apiRequest(`/expiry${qs.toString() ? `?${qs.toString()}` : ''}`);
    const rows = data.items || [];
    setItems(includeExhausted || !highlightedId ? rows : rows.filter(
      (row) => row.purchaseItemId === highlightedId || Number(row.remainingQty) > 0,
    ));
    setSummary(data.summary || {});
    setReferenceDate(data.referenceDate || '');
  }

  useEffect(() => {
    setLoading(true);
    loadExpiry()
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, [includeExhausted, highlightedId]);

  const filteredItems = useMemo(() => {
    if (statusFilter === 'DUE') {
      return items.filter(i => ['URGENT', 'EXPIRES_TODAY', 'EXPIRING_SOON'].includes(i.status));
    }
    if (!statusFilter) return items;
    return items.filter((item) => item.status === statusFilter);
  }, [items, statusFilter]);

  async function handleRunCheck() {
    setChecking(true);
    setError('');
    try {
      const data = await apiRequest('/expiry/check', { method: 'POST' });
      const res = data.result;
      if (res?.failed) {
        setError(`Expiry check failed: ${res.error}`);
      } else if (res?.skipped) {
        notify('An expiry check is already running.');
      } else {
        notify(
          `Expiry check completed: ${res.itemsChecked} batches scanned, ${res.batchesExpired} expired, ${res.alertsCreated} new notification(s) created.`,
        );
      }
      await loadExpiry();
    } catch (err) {
      setError(err.message);
    } finally {
      setChecking(false);
    }
  }

  function formatDaysRemaining(days) {
    if (days < 0) return `${Math.abs(days)}d overdue`;
    if (days === 0) return 'Today';
    if (days === 1) return '1 day';
    return `${days} days`;
  }

  if (loading) return <Skeleton />;

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h2>Expiry management</h2>
          <p>
            Checks remove stock from batches that have passed their expiry date
            {referenceDate ? ` · as of ${referenceDate}` : ''}.
          </p>
        </div>
        {isManager && (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={checking}
            onClick={handleRunCheck}
          >
            <RefreshCw size={16} />
            {checking ? 'Checking…' : 'Process expired stock'}
          </button>
        )}
      </div>

      <ErrorBox error={error} />

      <div className="grid-5">
        <Stat title="Expired" value={summary.expired} icon={ShieldAlert} tone="rose" />
        <Stat title="Expires today" value={summary.expiresToday} icon={AlertTriangle} tone="rose" />
        <Stat title="Urgent (1–7d)" value={summary.urgent} icon={CalendarClock} tone="amber" />
        <Stat title="Expiring soon" value={summary.expiringSoon} icon={Clock} tone="blue" />
        <Stat title="Safe" value={summary.safe} icon={CheckCircle2} tone="green" />
      </div>

      <div className="card toolbar" style={{ justifyContent: 'space-between' }}>
        <div className="toolbar">
          <label className="inline">
            Status
            <select
              aria-label="Filter by expiry status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                if (highlightedId) {
                  params.delete('highlight');
                  setParams(params, { replace: true });
                }
              }}
            >
              {STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={includeExhausted}
              onChange={(e) => setIncludeExhausted(e.target.checked)}
            />
            Include sold-out batches
          </label>
        </div>
        {highlightedId && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              params.delete('highlight');
              setParams(params, { replace: true });
            }}
          >
            Clear highlight
          </button>
        )}
      </div>

      <DataTable
        rows={filteredItems}
        columns={[
          ['Product', (i) => i.productName],
          ['Purchase ID', (i) => i.purchaseNumber],
          ['Supplier', (i) => i.supplierName],
          ['Purchase Date', (i) => i.purchaseDate],
          ['Expiry Date', (i) => i.expiryDate],
          ['Remaining Qty', (i) => Number(i.remainingQty)],
          ['Days Remaining', (i) => i.daysRemaining],
          ['Status', (i) => i.statusLabel],
        ]}
        search="Search by product name, SKU, purchase ID or supplier"
      >
        {(item) => (
          <tr
            key={item.purchaseItemId}
            className={highlightedId === item.purchaseItemId ? 'row-highlight' : undefined}
          >
            <td>
              <strong>{item.productName}</strong>
              <small className="mono">{item.sku}</small>
            </td>
            <td className="mono">{item.purchaseNumber}</td>
            <td>{item.supplierName}</td>
            <td>{item.purchaseDate}</td>
            <td className="mono">{item.expiryDate}</td>
            <td className="num">
              <strong>
                {+item.remainingQty} {item.unitOfMeasure}
              </strong>
              <small>of {+item.purchasedQty}</small>
            </td>
            <td className="num">{formatDaysRemaining(item.daysRemaining)}</td>
            <td>
              <span className={`badge ${STATUS_BADGE_CLASS[item.status] || 'badge-info'}`}>
                {item.statusLabel}
              </span>
            </td>
          </tr>
        )}
      </DataTable>
    </div>
  );
}
