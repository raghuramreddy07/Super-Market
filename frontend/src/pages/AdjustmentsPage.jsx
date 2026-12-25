import { DataTable, Dialog, AddButton, Skeleton, ErrorBox, useFeedback, stock } from '../components/UI';

import { useEffect, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

export function AdjustmentsPage() {
  const [open, toggle] = useState(false);
  const [loading, wait] = useState(true);
  const { notify, confirm } = useFeedback();
  const [busy, working] = useState(false);

  const { user } = useAuth();
  const canCorrection = user.role === 'MANAGER';

  const [adjustments, setAdjustments] = useState([]);
  const [products, setProducts] = useState([]);
  const [productId, setProductId] = useState('');
  const [reason, setReason] = useState('DAMAGED');
  const [quantityDelta, setQuantityDelta] = useState('-1');
  const [unitCost, setUnitCost] = useState('');
  const needsCost = reason === 'CORRECTION' && Number(quantityDelta) > 0;
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');

  async function loadAll() {
    const [adjData, prodData] = await Promise.all([
      apiRequest('/stock-adjustments'),
      apiRequest('/products'),
    ]);
    setAdjustments(adjData.adjustments);
    setProducts(prodData.products);
    if (!productId && prodData.products.length > 0) {
      setProductId(prodData.products[0].id);
    }
  }

  useEffect(() => {
    loadAll()
      .catch((err) => setError(err.message))
      .finally(() => wait(false));
  }, []);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!(await confirm('Apply this stock adjustment?'))) return;
    setError('');

    working(true);
    try {
      const data = await apiRequest('/stock-adjustments', {
        method: 'POST',
        body: { productId, reason, quantityDelta, notes, unitCost: needsCost ? unitCost : undefined },
      });
      notify(
        `Adjustment recorded: ${data.adjustment.product.name} (${data.adjustment.stockBefore} → ${data.adjustment.stockAfter}).`,
      );
      setNotes('');
      setUnitCost('');
      toggle(false);
      await loadAll();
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
          <h2>Stock adjustments</h2>
          <p>Record shrinkage (damaged, expired, missing) and inventory count corrections.</p>
        </div>
        <AddButton
          onClick={() => {
            setError('');
            toggle(true);
          }}
        >
          Record adjustment
        </AddButton>
      </div>
      {open ? (
        <Dialog
          drawer
          title={'Record adjustment'}
          close={() => {
            setError('');
            toggle(false);
          }}
        >
          <fieldset disabled={busy} className="stack">
            <form className="stack" onSubmit={handleSubmit}>
              <div className="grid-4">
                <label>
                  Product
                  <select required value={productId} onChange={(e) => setProductId(e.target.value)}>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} (Stock: {p.currentStock})
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Reason
                  <select value={reason} onChange={(e) => setReason(e.target.value)}>
                    <option value="DAMAGED">Damaged</option>
                    <option value="EXPIRED">Expired</option>
                    <option value="MISSING">Missing / Shrinkage</option>
                    {canCorrection && <option value="CORRECTION">Inventory Correction</option>}
                  </select>
                </label>
                <label>
                  Quantity Delta (e.g., -2 or +5)
                  <input
                    type="number"
                    step="0.001"
                    required
                    value={quantityDelta}
                    onChange={(e) => setQuantityDelta(e.target.value)}
                  />
                </label>
                {needsCost && (
                  <label>
                    Unit cost of added stock
                    <input
                      required
                      type="number"
                      min="0"
                      step="0.01"
                      value={unitCost}
                      onChange={(e) => setUnitCost(e.target.value)}
                    />
                  </label>
                )}
                <label>
                  Notes (required)
                  <input
                    required
                    minLength={3}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Explain why stock changed"
                  />
                </label>
              </div>
              <div>
                <strong>
                  Stock after adjustment:{' '}
                  {Number(products.find((p) => p.id === productId)?.currentStock || 0)} →{' '}
                  {Number(
                    (
                      Number(products.find((p) => p.id === productId)?.currentStock || 0) +
                      Number(quantityDelta)
                    ).toFixed(3),
                  )}
                </strong>
                <button type="submit" className="btn btn-primary" disabled={!productId}>
                  Apply Stock Adjustment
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
          date={(a) => a.createdAt}
          rows={adjustments}
          columns={[
            ['Date', (a) => a.createdAt],
            ['Product', (a) => a.product.name],
            ['Reason', (a) => a.reason],
            ['Change', (a) => a.quantityDelta],
            ['Before → After', (a) => a.stockAfter],
            ['Notes', (a) => a.notes],
            ['By', (a) => a.adjustedBy?.fullName ?? 'System'],
          ]}
          filters={{ reasons: (a) => a.reason }}
          search="Search adjustments"
        >
          {(a) => (
            <tr key={a.id}>
              <td style={{ fontSize: '0.82rem' }}>{new Date(a.createdAt).toLocaleString()}</td>
              <td>
                <strong>{a.product.name}</strong>
              </td>
              <td>
                <span className="badge badge-warning">{a.reason}</span>
              </td>
              <td className="num">{a.quantityDelta}</td>
              <td className="num">
                {a.stockBefore} → {a.stockAfter}
              </td>
              <td>{a.notes}</td>
              <td>{a.adjustedBy?.fullName ?? 'System'}</td>
            </tr>
          )}
        </DataTable>
      </fieldset>
    </div>
  );
}
