import { DataTable, Dialog, Skeleton, ErrorBox, useFeedback, stock } from '../components/UI';
import { Link, useSearchParams } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

export function SalesHistoryPage() {
  const [params] = useSearchParams();

  const [loading, wait] = useState(true);
  const { notify, confirm } = useFeedback();
  const [busy, working] = useState(false);

  const { user, formatCurrency } = useAuth();
  const canVoid = user.role === 'MANAGER';

  const [sales, setSales] = useState([]);
  const [selectedSale, setSelectedSale] = useState(null);
  const [voidReason, setVoidReason] = useState('');
  const [error, setError] = useState('');

  async function loadSales() {
    const data = await apiRequest('/sales');
    setSales(data.sales);
  }

  useEffect(() => {
    loadSales()
      .catch((err) => setError(err.message))
      .finally(() => wait(false));
  }, []);

  async function handleVoid(saleId) {
    if (!voidReason.trim() || voidReason.trim().length < 3) {
      setError('Please enter a void reason (at least 3 characters).');
      return;
    }
    if (!(await confirm('Void this sale and restore stock?'))) return;
    setError('');
    working(true);
    try {
      const data = await apiRequest(`/sales/${saleId}/void`, {
        method: 'POST',
        body: { reason: voidReason.trim() },
      });
      setSelectedSale(data.sale);
      setVoidReason('');
      notify(`Sale ${data.sale.saleNumber} voided and stock restored.`);
      await loadSales();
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
          <h2>Sales history</h2>
          <p>Inspect completed receipts and void transactions when authorized.</p>
        </div>
      </div>
      {selectedSale ? (
        <Dialog
          drawer
          title={'Sale details'}
          close={() => {
            setError('');
            setSelectedSale(null);
          }}
        >
          <fieldset disabled={busy} className="stack">
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 className="mono" style={{ margin: 0 }}>
                  {selectedSale.saleNumber}
                </h3>
                <span
                  className={`badge ${selectedSale.status === 'COMPLETED' ? 'badge-success' : 'badge-danger'}`}
                >
                  {selectedSale.status}
                </span>
              </div>
              <div style={{ fontSize: '0.88rem', color: 'var(--text-muted)' }}>
                Cashier: {selectedSale.cashier?.fullName} • Payment: {selectedSale.paymentMethod} •
                Customer: {selectedSale.customer?.fullName || 'Walk-in'}
              </div>

              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th>Qty</th>
                      <th>Unit Price</th>
                      <th>Line Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedSale.items.map((item) => (
                      <tr key={item.id}>
                        <td>{item.product.name}</td>
                        <td className="num">{item.quantity}</td>
                        <td className="num">{formatCurrency(item.unitPrice)}</td>
                        <td className="num">{formatCurrency(item.lineTotal)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="spread">
                Subtotal <b>{formatCurrency(selectedSale.subtotalAmount)}</b>
              </div>
              <div className="spread">
                Tax <b>{formatCurrency(selectedSale.taxAmount)}</b>
              </div>
              <div className="spread">
                Discount <b>{formatCurrency(selectedSale.discountAmount)}</b>
              </div>
              <div className="spread">
                <span>Total</span>
                <span className="num">{formatCurrency(selectedSale.totalAmount)}</span>
              </div>

              {selectedSale.status === 'VOIDED' && (
                <div className="alert-error">
                  Voided by {selectedSale.voidedBy?.fullName}: {selectedSale.voidReason}
                </div>
              )}

              {selectedSale.status === 'COMPLETED' && (
                <div className="toolbar" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                  <Link
                    className="btn btn-secondary"
                    to={`/returns?bill=${encodeURIComponent(selectedSale.saleNumber)}`}
                  >
                    Process Return / Refund
                  </Link>
                </div>
              )}

              {canVoid && selectedSale.status === 'COMPLETED' && (
                selectedSale.hasReturns ? (
                  <small>
                    This sale has recorded returns and cannot be voided. Process remaining items under Returns &amp; refunds.
                  </small>
                ) : (
                  <div className="stack" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                    <label>
                      Void Reason
                      <input
                        type="text"
                        value={voidReason}
                        onChange={(e) => setVoidReason(e.target.value)}
                        placeholder="e.g., Duplicate checkout"
                      />
                    </label>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() => handleVoid(selectedSale.id)}
                    >
                      Void Sale &amp; Restore Stock
                    </button>
                  </div>
                )
              )}
            </>
            <ErrorBox error={error} />
          </fieldset>
        </Dialog>
      ) : (
        <ErrorBox error={error} />
      )}

      {params.has('customerId') && <Link to="/sales">Clear customer filter</Link>}
      <fieldset disabled={busy}>
        <DataTable
          date={(s) => s.completedAt}
          rows={sales.filter(
            (s) => !params.has('customerId') || s.customerId === params.get('customerId'),
          )}
          columns={[
            ['Sale', (s) => s.saleNumber],
            ['Customer', (s) => s.customer?.fullName || 'Walk-in'],
            ['Payment', (s) => s.paymentMethod],
            ['Status', (s) => s.status],
            ['Total', (s) => s.totalAmount],
            ['Date', (s) => s.completedAt],
          ]}
          filters={{ statuses: (s) => s.status, payments: (s) => s.paymentMethod }}
          search="Search sales"
        >
          {(s) => (
            <tr
              key={s.id}
              onClick={() => {
                setError('');
                setVoidReason('');
                setSelectedSale(s);
              }}
              style={{
                cursor: 'pointer',
                background: selectedSale?.id === s.id ? 'var(--surface-alt)' : undefined,
              }}
            >
              <td>
                <button className="link">{s.saleNumber}</button>
              </td>
              <td>{s.customer?.fullName || 'Walk-in'}</td>
              <td>{s.paymentMethod}</td>
              <td>
                <span className={`badge ${s.status === 'COMPLETED' ? 'badge-success' : 'badge-danger'}`}>
                  {s.status}
                </span>
              </td>
              <td className="num">{formatCurrency(s.totalAmount)}</td>
              <td style={{ fontSize: '0.82rem' }}>{new Date(s.completedAt).toLocaleString()}</td>
            </tr>
          )}
        </DataTable>
      </fieldset>
    </div>
  );
}
