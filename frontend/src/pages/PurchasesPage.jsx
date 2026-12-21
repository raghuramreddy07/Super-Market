import {
  DataTable,
  Dialog,
  AddButton,
  Skeleton,
  ErrorBox,
  useFeedback,
  stock,
  Field,
} from '../components/UI';
import { Link, useSearchParams } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

function todayYmd() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

const emptyLine = (product) => ({
  productId: product?.id || '',
  quantity: '1',
  unitCost: product?.costPrice || '0.00',
  expiryDate: '',
});

export function PurchasesPage() {
  const [params] = useSearchParams();
  const [open, toggle] = useState(params.has('new'));
  const [selectedPurchase, setSelectedPurchase] = useState(null);
  const [loading, wait] = useState(true);
  const { notify, confirm } = useFeedback();
  const [busy, working] = useState(false);

  const { user, formatCurrency } = useAuth();
  const canCancel = user.role === 'MANAGER';
  const isManager = user.role === 'MANAGER';
  const [purchases, setPurchases] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [products, setProducts] = useState([]);
  const [supplierSearch, searchSupplier] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(todayYmd());
  const [tax, setTax] = useState('0'),
    [discount, setDiscount] = useState('0');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState([{ productId: '', quantity: '1', unitCost: '0.00', expiryDate: '' }]);
  const [error, setError] = useState('');

  async function loadAll() {
    const [poData, supData, prodData] = await Promise.all([
      apiRequest('/purchases'),
      apiRequest('/suppliers'),
      apiRequest('/products'),
    ]);
    setPurchases(poData.purchases);
    setSuppliers(supData.suppliers);
    setProducts(prodData.products);

    if (!supplierSearch && !supplierId && supData.suppliers.length > 0) {
      setSupplierId(supData.suppliers[0].id);
    }
    if (prodData.products.length > 0) {
      setLines((prev) =>
        prev.map((l) =>
          l.productId
            ? l
            : {
                ...l,
                productId: prodData.products[0].id,
                unitCost: prodData.products[0].costPrice || '0.00',
              },
        ),
      );
    }
  }

  useEffect(() => {
    loadAll()
      .catch((err) => setError(err.message))
      .finally(() => wait(false));
  }, []);

  function addLine() {
    setLines((prev) => [...prev, emptyLine(products[0])]);
  }

  function updateLine(idx, field, val) {
    setLines((prev) =>
      prev.map((line, i) => {
        if (i !== idx) return line;
        if (field === 'productId') {
          const prod = products.find((p) => p.id === val);
          return { ...line, productId: val, unitCost: prod?.costPrice || line.unitCost };
        }
        return { ...line, [field]: val };
      }),
    );
  }

  function removeLine(idx) {
    setLines((prev) => prev.filter((_, i) => i !== idx));
  }

  async function handleCreateDraft(e) {
    e.preventDefault();
    setError('');

    working(true);
    try {
      const data = await apiRequest('/purchases', {
        method: 'POST',
        body: {
          supplierId,
          purchaseDate: purchaseDate || undefined,
          notes: notes || null,
          items: lines.map((l) => ({
            productId: l.productId,
            quantity: l.quantity,
            unitCost: l.unitCost,
            expiryDate: l.expiryDate || null,
          })),
          taxAmount: tax,
          discountAmount: discount,
        },
      });
      notify(`Draft purchase ${data.purchase.purchaseNumber} created (stock unchanged until received).`);
      searchSupplier('');
      setPurchaseDate(todayYmd());
      setNotes('');
      setTax('0');
      setDiscount('0');
      setLines([emptyLine(products[0])]);
      toggle(false);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      working(false);
    }
  }

  async function handleReceive(id) {
    if (!(await confirm('Receive this purchase and update stock and average costs?'))) return;
    setError('');

    working(true);
    try {
      const data = await apiRequest(`/purchases/${id}/receive`, { method: 'POST' });
      notify(`Purchase ${data.purchase.purchaseNumber} received — product stock updated.`);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      working(false);
    }
  }

  async function handleCancel(id) {
    if (!(await confirm('Cancel this draft purchase?'))) return;
    setError('');

    working(true);
    try {
      const data = await apiRequest(`/purchases/${id}/cancel`, { method: 'POST' });
      notify(`Purchase ${data.purchase.purchaseNumber} cancelled.`);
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
          <h2>Purchases &amp; Receiving</h2>
          <p>Create supplier purchase drafts and receive shipments into stock.</p>
        </div>
        <AddButton
          onClick={() => {
            setError('');
            toggle(true);
          }}
        >
          New purchase
        </AddButton>
      </div>
      {open ? (
        <Dialog
          drawer
          title={'New purchase'}
          close={() => {
            setError('');
            toggle(false);
          }}
        >
          <fieldset disabled={busy} className="stack">
            <form className="stack" onSubmit={handleCreateDraft}>
              {(!suppliers.length || !products.length) && (
                <p>
                  Add a <Link to="/suppliers">supplier</Link> and a <Link to="/products">product</Link>{' '}
                  before creating a purchase.
                </p>
              )}

              <div className="grid-2">
                {suppliers.length > 5 && (
                  <Field
                    type="search"
                    label="Find supplier"
                    placeholder="Name or phone"
                    value={supplierSearch}
                    onChange={(e) => {
                      searchSupplier(e.target.value);
                      setSupplierId('');
                    }}
                  />
                )}
                <label>
                  Supplier
                  <select required value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                    <option value="">Choose a supplier</option>
                    {suppliers
                      .filter((s) =>
                        (s.name + ' ' + (s.phone || ''))
                          .toLowerCase()
                          .includes(supplierSearch.trim().toLowerCase()),
                      )
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  Purchase Date
                  <input
                    type="date"
                    required
                    value={purchaseDate}
                    onChange={(e) => setPurchaseDate(e.target.value)}
                  />
                </label>
                <label>
                  Notes
                  <input
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Invoice reference or delivery note"
                  />
                </label>
              </div>

              <div className="stack">
                {lines.map((line, idx) => (
                  <div
                    key={idx}
                    className="card stack"
                    style={{ padding: 12, background: 'var(--surface-alt)' }}
                  >
                    <div className="grid-2">
                      <label>
                        Product
                        <select
                          value={line.productId}
                          onChange={(e) => updateLine(idx, 'productId', e.target.value)}
                        >
                          {products.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.sku})
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Expiry Date (optional)
                        <input
                          type="date"
                          value={line.expiryDate || ''}
                          onChange={(e) => updateLine(idx, 'expiryDate', e.target.value)}
                        />
                      </label>
                    </div>
                    <div className="grid-3" style={{ alignItems: 'end' }}>
                      <label>
                        Quantity
                        <input
                          type="number"
                          min="0.001"
                          step="0.001"
                          required
                          value={line.quantity}
                          onChange={(e) => updateLine(idx, 'quantity', e.target.value)}
                        />
                      </label>
                      <label>
                        Unit Cost
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          required
                          value={line.unitCost}
                          onChange={(e) => updateLine(idx, 'unitCost', e.target.value)}
                        />
                      </label>
                      <div className="spread">
                        <small>Line · {formatCurrency(line.quantity * line.unitCost)}</small>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={lines.length === 1}
                          onClick={() => removeLine(idx)}
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid-2">
                <Field
                  label="Tax"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={tax}
                  onChange={(e) => setTax(e.target.value)}
                />
                <Field
                  label="Discount"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={discount}
                  onChange={(e) => setDiscount(e.target.value)}
                />
              </div>
              <h3>
                Total{' '}
                {formatCurrency(
                  lines.reduce((sum, l) => sum + Math.round(l.quantity * l.unitCost * 100) / 100, 0) +
                    Number(tax) -
                    Number(discount),
                )}
              </h3>
              <div className="toolbar">
                <button type="button" className="btn btn-secondary" onClick={addLine}>
                  + Add Line
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={!supplierId || products.length === 0}
                >
                  Create Draft PO
                </button>
              </div>
            </form>
            <ErrorBox error={error} />
          </fieldset>
        </Dialog>
      ) : (
        <ErrorBox error={error} />
      )}
      {params.size > 0 && !params.has('new') && <Link to={location.pathname}>Clear linked filter</Link>}
      <fieldset disabled={busy}>
        <DataTable
          date={(p) => p.purchaseDate || p.createdAt}
          rows={purchases.filter(
            (p) => !params.has('supplierId') || p.supplierId === params.get('supplierId'),
          )}
          columns={[
            ['Purchase', (p) => p.purchaseNumber],
            ['Supplier', (p) => p.supplier.name],
            ['Purchase Date', (p) => p.purchaseDate],
            ['Items', (p) => p.items.map((i) => i.product.name).join(' ')],
            ['Total', (p) => Number(p.totalAmount)],
            ['Status', (p) => p.status],
            isManager && ['Payment', (p) => p.paymentStatusLabel],
            ['Actions'],
          ]}
          filters={{
            statuses: (p) => p.status,
            suppliers: (p) => p.supplier.name,
            ...(isManager ? { payment: (p) => p.paymentStatusLabel } : {}),
          }}
          search="Search purchases"
        >
          {(po) => (
            <tr key={po.id} onClick={() => setSelectedPurchase(po)} style={{ cursor: 'pointer' }}>
              <td className="mono">
                <button
                  type="button"
                  className="link"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedPurchase(po);
                  }}
                >
                  {po.purchaseNumber}
                </button>
              </td>
              <td>{po.supplier?.name}</td>
              <td style={{ fontSize: '0.82rem' }}>
                <strong>{po.purchaseDate}</strong>
                <small>Logged {new Date(po.createdAt).toLocaleDateString()}</small>
              </td>
              <td>
                {po.items.map((item) => (
                  <div key={item.id} style={{ fontSize: '0.82rem' }}>
                    {item.product.name}: {+item.quantity} × {formatCurrency(item.unitCost)}
                    {item.expiryDate ? (
                      <small style={{ display: 'inline', marginLeft: 6 }}>
                        (Exp: {item.expiryDate})
                      </small>
                    ) : null}
                  </div>
                ))}
              </td>
              <td className="num">{formatCurrency(po.totalAmount)}</td>
              <td>
                <span
                  className={`badge ${
                    po.status === 'RECEIVED'
                      ? 'badge-success'
                      : po.status === 'DRAFT'
                        ? 'badge-warning'
                        : 'badge-danger'
                  }`}
                >
                  {po.status}
                </span>
              </td>
              {isManager && (
                <td>
                  <span
                    className={`badge ${
                      po.paymentStatus === 'FULLY_PAID'
                        ? 'badge-success'
                        : po.paymentStatus === 'PARTIALLY_PAID'
                          ? 'badge-warning'
                          : 'badge-danger'
                    }`}
                  >
                    {po.paymentStatusLabel || 'Unpaid'}
                  </span>
                </td>
              )}
              <td>
                {po.status === 'DRAFT' && (
                  <div className="toolbar" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => handleReceive(po.id)}
                    >
                      Receive Stock
                    </button>
                    {canCancel && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => handleCancel(po.id)}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                )}
              </td>
            </tr>
          )}
        </DataTable>
      </fieldset>

      {selectedPurchase && (
        <Dialog
          drawer
          title={`Purchase ${selectedPurchase.purchaseNumber}`}
          close={() => setSelectedPurchase(null)}
        >
          <div className="stack">
            <div className="spread">
              <div>
                <strong>{selectedPurchase.supplier?.name}</strong>
                <small>
                  Purchase date: <b>{selectedPurchase.purchaseDate}</b>
                </small>
                <small>
                  Record created: {new Date(selectedPurchase.createdAt).toLocaleString()} by{' '}
                  {selectedPurchase.createdBy?.fullName}
                </small>
                {selectedPurchase.receivedAt && (
                  <small>
                    Received: {new Date(selectedPurchase.receivedAt).toLocaleString()} by{' '}
                    {selectedPurchase.receivedBy?.fullName}
                  </small>
                )}
              </div>
              <span
                className={`badge ${
                  selectedPurchase.status === 'RECEIVED'
                    ? 'badge-success'
                    : selectedPurchase.status === 'DRAFT'
                      ? 'badge-warning'
                      : 'badge-danger'
                }`}
              >
                {selectedPurchase.status}
              </span>
            </div>

            {selectedPurchase.notes && (
              <div>
                <small>Notes</small>
                <p>{selectedPurchase.notes}</p>
              </div>
            )}

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Qty</th>
                    <th>Remaining</th>
                    <th>Unit Cost</th>
                    <th>Expiry Date</th>
                    <th>Line Total</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedPurchase.items.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <strong>{item.product.name}</strong>
                        <small className="mono">{item.product.sku}</small>
                      </td>
                      <td className="num">
                        {+item.quantity} {item.product.unitOfMeasure}
                      </td>
                      <td className="num">
                        {item.remainingQty !== null && item.remainingQty !== undefined
                          ? `${+item.remainingQty} ${item.product.unitOfMeasure}`
                          : '—'}
                      </td>
                      <td className="num">{formatCurrency(item.unitCost)}</td>
                      <td className="mono">{item.expiryDate || '—'}</td>
                      <td className="num">{formatCurrency(item.lineTotal)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="spread">
              Subtotal <b>{formatCurrency(selectedPurchase.subtotalAmount)}</b>
            </div>
            <div className="spread">
              Tax <b>{formatCurrency(selectedPurchase.taxAmount)}</b>
            </div>
            <div className="spread">
              Discount <b>{formatCurrency(selectedPurchase.discountAmount)}</b>
            </div>
            <div className="spread">
              <strong>Total</strong>
              <strong>{formatCurrency(selectedPurchase.totalAmount)}</strong>
            </div>

            {isManager && selectedPurchase.paymentStatusLabel && (
              <div className="spread" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                <div>
                  <small>
                    Paid: {formatCurrency(selectedPurchase.paidAmount)} · Balance:{' '}
                    {formatCurrency(selectedPurchase.balanceAmount)}
                  </small>
                </div>
                <Link to="/payments">Manage payments ↗</Link>
              </div>
            )}
          </div>
        </Dialog>
      )}
    </div>
  );
}
