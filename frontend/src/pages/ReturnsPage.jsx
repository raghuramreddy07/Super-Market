import { RotateCcw, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { apiRequest } from '../api/client.js';
import { DataTable, Dialog, ErrorBox, Skeleton, useFeedback } from '../components/UI';
import { useAuth } from '../context/AuthContext.jsx';

function calcLineRefundPreview(item, qtyInput) {
  const qty = Number(qtyInput);
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  const origQty = Number(item.originalQty);
  const discount = Number(item.discountAmount || 0);
  if (discount === 0) {
    return Math.round(qty * Number(item.unitPrice) * 100) / 100;
  }
  const lineTotal = Number(item.lineTotal);
  return Math.round(((lineTotal * qty) / origQty) * 100) / 100;
}

export function ReturnsPage() {
  const { formatCurrency } = useAuth();
  const { confirm, notify } = useFeedback();
  const [params] = useSearchParams();

  const [loadingHistory, setLoadingHistory] = useState(true);
  const [returnsHistory, setReturnsHistory] = useState([]);
  const [selectedReturn, setSelectedReturn] = useState(null);

  const [billInput, setBillInput] = useState(params.get('bill') || '');
  const [lookingUp, setLookingUp] = useState(false);
  const [verifiedSale, setVerifiedSale] = useState(null);
  const [selections, setSelections] = useState({});
  const [refundMethod, setRefundMethod] = useState('CASH');
  const [overallReason, setOverallReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  async function loadHistory() {
    const data = await apiRequest('/sales-returns');
    setReturnsHistory(data.returns || []);
  }

  useEffect(() => {
    loadHistory()
      .catch((err) => setError(err.message))
      .finally(() => setLoadingHistory(false));
  }, []);

  useEffect(() => {
    const bill = params.get('bill');
    if (bill) {
      setBillInput(bill);
      verifyBill(bill);
    }
  }, [params]);

  async function verifyBill(numberToLookup) {
    const trimmed = String(numberToLookup ?? billInput).trim();
    if (!trimmed) {
      setError('Enter the original bill number to verify.');
      return;
    }
    setLookingUp(true);
    setError('');
    setSuccessMsg('');
    setVerifiedSale(null);
    setSelections({});
    try {
      const data = await apiRequest(`/sales-returns/lookup/${encodeURIComponent(trimmed)}`);
      const sale = data.sale;
      setVerifiedSale(sale);
      setRefundMethod(sale.paymentMethod || 'CASH');
      const init = {};
      for (const item of sale.items) {
        init[item.id] = {
          selected: false,
          quantity: Number(item.returnableQty) > 0 ? String(Math.min(1, Number(item.returnableQty))) : '0',
          condition: 'GOOD',
          reason: '',
        };
      }
      setSelections(init);
    } catch (err) {
      setError(err.message);
    } finally {
      setLookingUp(false);
    }
  }

  function handleLookupSubmit(e) {
    e.preventDefault();
    verifyBill(billInput);
  }

  function updateSelection(saleItemId, patch) {
    setSelections((prev) => ({
      ...prev,
      [saleItemId]: {
        ...prev[saleItemId],
        ...patch,
      },
    }));
  }

  const selectedItems = useMemo(() => {
    if (!verifiedSale) return [];
    return verifiedSale.items
      .filter((item) => selections[item.id]?.selected && Number(item.returnableQty) > 0)
      .map((item) => {
        const sel = selections[item.id];
        return {
          item,
          quantity: sel.quantity,
          condition: sel.condition,
          reason: sel.reason,
          refundPreview: calcLineRefundPreview(item, sel.quantity),
        };
      });
  }, [verifiedSale, selections]);

  const totalRefundPreview = useMemo(
    () =>
      Math.round(selectedItems.reduce((sum, row) => sum + row.refundPreview, 0) * 100) / 100,
    [selectedItems],
  );

  async function handleConfirmReturn(e) {
    e.preventDefault();
    setError('');
    setSuccessMsg('');

    if (!verifiedSale) return;
    if (selectedItems.length === 0) {
      setError('Select at least one product to return.');
      return;
    }

    for (const row of selectedItems) {
      const qty = Number(row.quantity);
      const max = Number(row.item.returnableQty);
      if (!Number.isFinite(qty) || qty <= 0) {
        setError(`Enter a valid return quantity for "${row.item.product.name}".`);
        return;
      }
      if (qty > max) {
        setError(
          `Return quantity for "${row.item.product.name}" (${qty}) exceeds returnable quantity (${max}).`,
        );
        return;
      }
    }

    const ok = await confirm(
      `Confirm return for bill ${verifiedSale.saleNumber} with total refund ${formatCurrency(totalRefundPreview)} via ${refundMethod}?`,
    );
    if (!ok) return;

    setSubmitting(true);
    try {
      const data = await apiRequest('/sales-returns', {
        method: 'POST',
        body: {
          saleId: verifiedSale.id,
          refundMethod,
          reason: overallReason.trim() || null,
          items: selectedItems.map((row) => ({
            saleItemId: row.item.id,
            quantity: String(row.quantity),
            condition: row.condition,
            reason: row.reason.trim() || null,
          })),
        },
      });
      const ret = data.salesReturn;
      setSuccessMsg(
        `Return ${ret.returnNumber} processed — refund ${formatCurrency(ret.totalRefundAmount)} (${ret.refundMethod}).`,
      );
      notify(`Return ${ret.returnNumber} recorded.`);
      setOverallReason('');
      await Promise.all([verifyBill(verifiedSale.saleNumber), loadHistory()]);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h2>Returns &amp; refunds</h2>
          <p>Verify the original bill, process partial or full returns, and restock or log damaged items.</p>
        </div>
      </div>

      {successMsg && (
        <div className="alert-success" role="status">
          {successMsg}
        </div>
      )}
      <ErrorBox error={error} />

      <section className="card stack">
        <h3>
          <RotateCcw size={18} /> Process a return
        </h3>
        <form className="toolbar" onSubmit={handleLookupSubmit}>
          <label className="finder" style={{ maxWidth: 380 }}>
            <Search size={17} />
            <input
              aria-label="Original bill number"
              placeholder="Enter bill number (e.g. SL-20261220-XXXXXX)"
              value={billInput}
              onChange={(e) => setBillInput(e.target.value)}
            />
          </label>
          <button type="submit" className="btn btn-primary" disabled={lookingUp}>
            {lookingUp ? 'Verifying…' : 'Verify Bill'}
          </button>
          {verifiedSale && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setVerifiedSale(null);
                setSelections({});
                setBillInput('');
                setError('');
              }}
            >
              Clear
            </button>
          )}
        </form>

        {verifiedSale && (
          <form className="stack" onSubmit={handleConfirmReturn}>
            <div className="spread" style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
              <div>
                <strong className="mono" style={{ fontSize: '1rem' }}>
                  {verifiedSale.saleNumber}
                </strong>
                <small>
                  Customer: {verifiedSale.customer?.fullName || 'Walk-in'}
                  {verifiedSale.customer?.phone ? ` (${verifiedSale.customer.phone})` : ''} · Sold{' '}
                  {new Date(verifiedSale.completedAt).toLocaleString()} · Paid via{' '}
                  {verifiedSale.paymentMethod}
                </small>
              </div>
              <div style={{ textAlign: 'right' }}>
                <span
                  className={`badge ${verifiedSale.status === 'COMPLETED' ? 'badge-success' : 'badge-danger'}`}
                >
                  {verifiedSale.status}
                </span>
                <small>Original total: {formatCurrency(verifiedSale.totalAmount)}</small>
              </div>
            </div>

            {verifiedSale.status !== 'COMPLETED' ? (
              <div className="alert-error">
                This sale is {verifiedSale.status}. Returns can only be processed for COMPLETED bills.
              </div>
            ) : (
              <>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Return</th>
                        <th>Product</th>
                        <th>Sold</th>
                        <th>Returned</th>
                        <th>Returnable</th>
                        <th>Orig. Price</th>
                        <th>Qty to Return</th>
                        <th>Condition</th>
                        <th>Item Reason</th>
                        <th>Refund Preview</th>
                      </tr>
                    </thead>
                    <tbody>
                      {verifiedSale.items.map((item) => {
                        const sel = selections[item.id] || {
                          selected: false,
                          quantity: '0',
                          condition: 'GOOD',
                          reason: '',
                        };
                        const maxQty = Number(item.returnableQty);
                        const disabled = maxQty <= 0;
                        const preview = sel.selected && !disabled ? calcLineRefundPreview(item, sel.quantity) : 0;

                        return (
                          <tr key={item.id}>
                            <td>
                              <input
                                type="checkbox"
                                aria-label={`Select ${item.product.name} for return`}
                                disabled={disabled}
                                checked={Boolean(sel.selected && !disabled)}
                                onChange={(e) =>
                                  updateSelection(item.id, {
                                    selected: e.target.checked,
                                    quantity:
                                      e.target.checked && Number(sel.quantity) <= 0
                                        ? String(Math.min(1, maxQty))
                                        : sel.quantity,
                                  })
                                }
                              />
                            </td>
                            <td>
                              <strong>{item.product.name}</strong>
                              <small className="mono">{item.product.sku}</small>
                            </td>
                            <td className="num">
                              {+item.originalQty} {item.product.unitOfMeasure}
                            </td>
                            <td className="num">{+item.returnedQty}</td>
                            <td className="num">
                              <strong>{+item.returnableQty}</strong>
                            </td>
                            <td className="num">
                              {formatCurrency(item.unitPrice)}
                              {Number(item.discountAmount) > 0 && (
                                <small>Disc: -{formatCurrency(item.discountAmount)}</small>
                              )}
                            </td>
                            <td>
                              <input
                                type="number"
                                style={{ width: 92 }}
                                disabled={disabled || !sel.selected}
                                min={item.product.allowFractionalQty ? '0.001' : '1'}
                                step={item.product.allowFractionalQty ? '0.001' : '1'}
                                max={item.returnableQty}
                                value={sel.quantity}
                                onChange={(e) => updateSelection(item.id, { quantity: e.target.value })}
                              />
                            </td>
                            <td>
                              <select
                                style={{ minWidth: 160 }}
                                disabled={disabled || !sel.selected}
                                value={sel.condition}
                                onChange={(e) => updateSelection(item.id, { condition: e.target.value })}
                              >
                                <option value="GOOD">Good condition (Restock)</option>
                                <option value="DAMAGED">Damaged (No restock)</option>
                              </select>
                            </td>
                            <td>
                              <input
                                type="text"
                                style={{ minWidth: 140 }}
                                disabled={disabled || !sel.selected}
                                placeholder="Optional reason"
                                value={sel.reason}
                                onChange={(e) => updateSelection(item.id, { reason: e.target.value })}
                              />
                            </td>
                            <td className="num">
                              <strong>{formatCurrency(preview)}</strong>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="grid-3" style={{ alignItems: 'end' }}>
                  <label>
                    Refund Method
                    <select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value)}>
                      <option value="CASH">Cash</option>
                      <option value="CARD">Card</option>
                      <option value="MOBILE">UPI / Mobile</option>
                      <option value="OTHER">Other</option>
                    </select>
                  </label>
                  <label>
                    Return Notes / Reason (optional)
                    <input
                      type="text"
                      value={overallReason}
                      onChange={(e) => setOverallReason(e.target.value)}
                      placeholder="e.g., Customer brought wrong item / defective seal"
                    />
                  </label>
                  <div className="card" style={{ padding: '12px 16px', background: 'var(--surface-alt)' }}>
                    <small>Total refund (original bill prices)</small>
                    <strong style={{ fontSize: '1.35rem' }}>
                      {formatCurrency(totalRefundPreview)}
                    </strong>
                  </div>
                </div>

                <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={submitting || selectedItems.length === 0}
                  >
                    {submitting
                      ? 'Processing return…'
                      : `Confirm Return · ${formatCurrency(totalRefundPreview)}`}
                  </button>
                </div>
              </>
            )}

            {verifiedSale.previousReturns?.length > 0 && (
              <div className="stack" style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
                <h4>Previous returns on this bill</h4>
                {verifiedSale.previousReturns.map((pr) => (
                  <div key={pr.id} className="entry">
                    <div>
                      <b className="mono">{pr.returnNumber}</b>
                      <small>
                        {new Date(pr.returnDate).toLocaleString()} · {pr.processedBy?.fullName} ·{' '}
                        {pr.refundMethod}
                      </small>
                      <small>
                        {pr.items
                          .map((ri) => `${ri.productName}: ${+ri.quantity} (${ri.condition})`)
                          .join(', ')}
                      </small>
                    </div>
                    <b>{formatCurrency(pr.totalRefundAmount)}</b>
                  </div>
                ))}
              </div>
            )}
          </form>
        )}
      </section>

      <section className="stack">
        <h3>Return History</h3>
        {loadingHistory ? (
          <Skeleton />
        ) : (
          <DataTable
            date={(r) => r.returnDate}
            rows={returnsHistory}
            columns={[
              ['Return ID', (r) => r.returnNumber],
              ['Bill Number', (r) => r.sale?.saleNumber],
              ['Customer', (r) => r.sale?.customer?.fullName || 'Walk-in'],
              ['Items', (r) => r.items.map((i) => i.product.name).join(' ')],
              ['Refund Method', (r) => r.refundMethod],
              ['Refund Amount', (r) => Number(r.totalRefundAmount)],
              ['Date', (r) => r.returnDate],
            ]}
            filters={{ methods: (r) => r.refundMethod }}
            search="Search returns by return ID, bill number or customer"
          >
            {(ret) => (
              <tr
                key={ret.id}
                style={{ cursor: 'pointer' }}
                onClick={() => setSelectedReturn(ret)}
              >
                <td>
                  <button type="button" className="link mono">
                    {ret.returnNumber}
                  </button>
                </td>
                <td className="mono">{ret.sale?.saleNumber}</td>
                <td>{ret.sale?.customer?.fullName || 'Walk-in'}</td>
                <td>
                  {ret.items.map((i) => (
                    <div key={i.id} style={{ fontSize: '0.82rem' }}>
                      {i.product.name}: {+i.quantity}{' '}
                      <span
                        className={`badge ${i.condition === 'GOOD' ? 'badge-success' : 'badge-danger'}`}
                      >
                        {i.condition}
                      </span>
                    </div>
                  ))}
                </td>
                <td>{ret.refundMethod}</td>
                <td className="num">{formatCurrency(ret.totalRefundAmount)}</td>
                <td style={{ fontSize: '0.82rem' }}>{new Date(ret.returnDate).toLocaleString()}</td>
              </tr>
            )}
          </DataTable>
        )}
      </section>

      {selectedReturn && (
        <Dialog drawer title={`Return ${selectedReturn.returnNumber}`} close={() => setSelectedReturn(null)}>
          <div className="stack">
            <div className="spread">
              <div>
                <div>
                  Bill: <strong className="mono">{selectedReturn.sale?.saleNumber}</strong>
                </div>
                <small>
                  Customer: {selectedReturn.sale?.customer?.fullName || 'Walk-in'} · Processed by{' '}
                  {selectedReturn.processedBy?.fullName}
                </small>
                <small>{new Date(selectedReturn.returnDate).toLocaleString()}</small>
              </div>
              <div style={{ textAlign: 'right' }}>
                <small>Refund ({selectedReturn.refundMethod})</small>
                <strong style={{ fontSize: '1.25rem' }}>
                  {formatCurrency(selectedReturn.totalRefundAmount)}
                </strong>
              </div>
            </div>

            {selectedReturn.reason && (
              <div>
                <small>Notes</small>
                <p>{selectedReturn.reason}</p>
              </div>
            )}

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Qty</th>
                    <th>Orig. Price</th>
                    <th>Condition</th>
                    <th>Refund</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedReturn.items.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <strong>{item.product.name}</strong>
                        {item.reason && <small>{item.reason}</small>}
                      </td>
                      <td className="num">
                        {+item.quantity} {item.product.unitOfMeasure}
                      </td>
                      <td className="num">{formatCurrency(item.unitPrice)}</td>
                      <td>
                        <span
                          className={`badge ${item.condition === 'GOOD' ? 'badge-success' : 'badge-danger'}`}
                        >
                          {item.condition === 'GOOD' ? 'Good (Restocked)' : 'Damaged (Logged)'}
                        </span>
                      </td>
                      <td className="num">{formatCurrency(item.refundAmount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {selectedReturn.stockAdjustments?.length > 0 && (
              <div className="stack" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                <h4>Linked Damaged Stock adjustments</h4>
                {selectedReturn.stockAdjustments.map((adj) => (
                  <div key={adj.id} className="entry">
                    <div>
                      <span className="badge badge-warning">{adj.reason}</span>
                      <small>{adj.notes}</small>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Dialog>
      )}
    </div>
  );
}
