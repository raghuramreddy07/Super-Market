import { CheckCircle2, ClipboardList, Landmark, WalletCards } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { DataTable, Dialog, ErrorBox, Field, Skeleton, Stat, useFeedback } from '../components/UI';
import { useAuth } from '../context/AuthContext.jsx';

const STATUS_BADGE = {
  UNPAID: 'badge-danger',
  PARTIALLY_PAID: 'badge-warning',
  FULLY_PAID: 'badge-success',
};

function todayYmd() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

export function OutstandingPaymentsPage() {
  const { formatCurrency } = useAuth();
  const { notify } = useFeedback();

  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState({
    totalPurchaseAmount: '0.00',
    totalPaidAmount: '0.00',
    totalOutstandingAmount: '0.00',
    pendingPurchaseOrdersCount: 0,
  });
  const [purchases, setPurchases] = useState([]);
  const [selectedPurchase, setSelectedPurchase] = useState(null);
  const [showPaymentForm, setShowPaymentForm] = useState(false);

  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('CASH');
  const [paymentDate, setPaymentDate] = useState(todayYmd());
  const [referenceNumber, setReferenceNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');

  async function loadOutstanding() {
    const data = await apiRequest('/supplier-payments/outstanding');
    setSummary(data.summary);
    setPurchases(data.purchases || []);
    return data.purchases || [];
  }

  useEffect(() => {
    loadOutstanding()
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  function openPurchase(po) {
    setSelectedPurchase(po);
    setShowPaymentForm(false);
    setModalError('');
    setAmount(Number(po.balanceAmount) > 0 ? po.balanceAmount : '');
    setPaymentMethod('CASH');
    setPaymentDate(todayYmd());
    setReferenceNumber('');
    setNotes('');
  }

  async function handleRecordPayment(e) {
    e.preventDefault();
    if (!selectedPurchase) return;
    setModalError('');

    const amt = Number(amount);
    const bal = Number(selectedPurchase.balanceAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setModalError('Payment amount must be greater than zero.');
      return;
    }
    if (amt > bal) {
      setModalError(
        `Payment amount cannot exceed remaining balance (${formatCurrency(selectedPurchase.balanceAmount)}).`,
      );
      return;
    }

    setSaving(true);
    try {
      const data = await apiRequest('/supplier-payments', {
        method: 'POST',
        body: {
          purchaseId: selectedPurchase.id,
          amount: String(amount),
          paymentMethod,
          paymentDate,
          referenceNumber: referenceNumber.trim() || null,
          notes: notes.trim() || null,
        },
      });
      notify(
        `Payment of ${formatCurrency(data.payment.amount)} recorded for ${data.purchase.purchaseNumber}.`,
      );
      setSelectedPurchase(data.purchase);
      setShowPaymentForm(false);
      setAmount(Number(data.purchase.balanceAmount) > 0 ? data.purchase.balanceAmount : '');
      setReferenceNumber('');
      setNotes('');
      await loadOutstanding();
    } catch (err) {
      setModalError(err.message);
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <Skeleton />;

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h2>Outstanding Payments</h2>
          <p>Track supplier balances, record partial or full payments, and review payment history.</p>
        </div>
      </div>

      <ErrorBox error={error} />

      <div className="grid-4">
        <Stat
          title="Total purchase amount"
          value={formatCurrency(summary.totalPurchaseAmount)}
          icon={ClipboardList}
          tone="blue"
        />
        <Stat
          title="Total amount paid"
          value={formatCurrency(summary.totalPaidAmount)}
          icon={CheckCircle2}
          tone="green"
        />
        <Stat
          title="Total outstanding"
          value={formatCurrency(summary.totalOutstandingAmount)}
          icon={WalletCards}
          tone="amber"
        />
        <Stat
          title="Pending purchase orders"
          value={summary.pendingPurchaseOrdersCount}
          icon={Landmark}
          tone="purple"
        />
      </div>

      <DataTable
        date={(p) => p.purchaseDate}
        rows={purchases}
        columns={[
          ['Purchase ID', (p) => p.purchaseNumber],
          ['Supplier', (p) => p.supplier?.name],
          ['Purchase Date', (p) => p.purchaseDate],
          ['Total Amount', (p) => Number(p.totalAmount)],
          ['Paid Amount', (p) => Number(p.paidAmount)],
          ['Balance Amount', (p) => Number(p.balanceAmount)],
          ['Payment Status', (p) => p.paymentStatusLabel],
          ['Actions'],
        ]}
        filters={{
          statuses: (p) => p.paymentStatusLabel,
          suppliers: (p) => p.supplier?.name,
        }}
        search="Search purchase ID or supplier"
      >
        {(po) => (
          <tr key={po.id} onClick={() => openPurchase(po)} style={{ cursor: 'pointer' }}>
            <td className="mono">
              <button type="button" className="link">
                {po.purchaseNumber}
              </button>
              <small>{po.status}</small>
            </td>
            <td>{po.supplier?.name}</td>
            <td>{po.purchaseDate}</td>
            <td className="num">{formatCurrency(po.totalAmount)}</td>
            <td className="num">{formatCurrency(po.paidAmount)}</td>
            <td className="num">
              <strong>{formatCurrency(po.balanceAmount)}</strong>
            </td>
            <td>
              <span className={`badge ${STATUS_BADGE[po.paymentStatus] || 'badge-info'}`}>
                {po.paymentStatusLabel}
              </span>
            </td>
            <td>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={(e) => {
                  e.stopPropagation();
                  openPurchase(po);
                }}
              >
                {Number(po.balanceAmount) > 0 ? 'View / Pay' : 'History'}
              </button>
            </td>
          </tr>
        )}
      </DataTable>

      {selectedPurchase && (
        <Dialog
          drawer
          title={`Purchase ${selectedPurchase.purchaseNumber}`}
          close={() => {
            setModalError('');
            setSelectedPurchase(null);
          }}
        >
          <div className="stack">
            <div className="spread">
              <div>
                <strong>{selectedPurchase.supplier?.name}</strong>
                <small>
                  Purchase date: {selectedPurchase.purchaseDate} · PO status:{' '}
                  {selectedPurchase.status}
                </small>
              </div>
              <span
                className={`badge ${STATUS_BADGE[selectedPurchase.paymentStatus] || 'badge-info'}`}
              >
                {selectedPurchase.paymentStatusLabel}
              </span>
            </div>

            <div className="grid-3">
              <div className="stat-card">
                <div className="stat-label">Total amount</div>
                <div className="stat-value" style={{ fontSize: '1.25rem' }}>
                  {formatCurrency(selectedPurchase.totalAmount)}
                </div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Paid amount</div>
                <div className="stat-value" style={{ fontSize: '1.25rem', color: 'var(--primary)' }}>
                  {formatCurrency(selectedPurchase.paidAmount)}
                </div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Balance</div>
                <div
                  className="stat-value"
                  style={{
                    fontSize: '1.25rem',
                    color: Number(selectedPurchase.balanceAmount) > 0 ? 'var(--warning)' : undefined,
                  }}
                >
                  {formatCurrency(selectedPurchase.balanceAmount)}
                </div>
              </div>
            </div>

            {Number(selectedPurchase.balanceAmount) > 0 && !showPaymentForm && (
              <div>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setModalError('');
                    setAmount(selectedPurchase.balanceAmount);
                    setShowPaymentForm(true);
                  }}
                >
                  Record Payment
                </button>
              </div>
            )}

            {showPaymentForm && Number(selectedPurchase.balanceAmount) > 0 && (
              <form
                className="card stack"
                style={{ background: 'var(--surface-alt)' }}
                onSubmit={handleRecordPayment}
              >
                <h4>Record Payment</h4>
                <div className="grid-2">
                  <Field
                    label={`Amount (max ${formatCurrency(selectedPurchase.balanceAmount)})`}
                    type="number"
                    required
                    min="0.01"
                    max={selectedPurchase.balanceAmount}
                    step="0.01"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                  <label>
                    Payment Method
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value)}
                    >
                      <option value="CASH">Cash</option>
                      <option value="CARD">Card</option>
                      <option value="MOBILE">UPI / Mobile</option>
                      <option value="OTHER">Other / Bank transfer</option>
                    </select>
                  </label>
                  <Field
                    label="Payment Date"
                    type="date"
                    required
                    value={paymentDate}
                    onChange={(e) => setPaymentDate(e.target.value)}
                  />
                  <Field
                    label="Reference Number (optional)"
                    type="text"
                    maxLength={100}
                    placeholder="UTR / Cheque / Receipt #"
                    value={referenceNumber}
                    onChange={(e) => setReferenceNumber(e.target.value)}
                  />
                </div>
                <Field
                  label="Notes (optional)"
                  type="text"
                  maxLength={1000}
                  placeholder="Optional payment note"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
                <ErrorBox error={modalError} />
                <div className="toolbar">
                  <button type="submit" className="btn btn-primary" disabled={saving}>
                    {saving ? 'Saving payment…' : 'Save Payment'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={saving}
                    onClick={() => {
                      setModalError('');
                      setShowPaymentForm(false);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            <div className="stack" style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
              <h4>Payment History ({selectedPurchase.payments?.length || 0})</h4>
              {!selectedPurchase.payments || selectedPurchase.payments.length === 0 ? (
                <div className="empty" style={{ padding: '20px 10px' }}>
                  No payments recorded for this purchase order yet.
                </div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Method</th>
                        <th>Reference</th>
                        <th>Recorded By</th>
                        <th>Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedPurchase.payments.map((pay) => (
                        <tr key={pay.id}>
                          <td>{pay.paymentDate}</td>
                          <td>{pay.paymentMethod}</td>
                          <td>
                            {pay.referenceNumber || '—'}
                            {pay.notes && <small>{pay.notes}</small>}
                          </td>
                          <td>{pay.recordedBy?.fullName || '—'}</td>
                          <td className="num">
                            <strong>{formatCurrency(pay.amount)}</strong>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
