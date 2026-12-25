import { Badge, stock, SearchField, Skeleton, useFeedback, Field } from '../components/UI';
import { ScanBarcode, Printer, ShoppingBasket, Plus, Minus, Trash2, LayoutGrid, List, Box } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

export function PosPage() {
  const { user, formatCurrency } = useAuth();
  const canDiscount = user.role === 'MANAGER';

  const [products, setProducts] = useState([]);
  const [query, setQuery] = useState('');
  const [cart, setCart] = useState([]);
  const attempt = useRef(null);
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('CASH');
  const [discountAmount, setDiscountAmount] = useState('0.00');
  const [taxAmount, setTaxAmount] = useState('0.00');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const [category, filter] = useState(''),
    [list, toggle] = useState(false),
    [basket, setBasket] = useState(false);
  const [loading, setLoading] = useState(true),
    [lookup, setLookup] = useState('');
  const { confirm, notify } = useFeedback();
  const scanBuffer = useRef({ chars: '', lastTime: 0 });

  async function loadCatalog() {
    const prodData = await apiRequest('/products');
    setProducts(prodData.products);
  }

  useEffect(() => {
    loadCatalog()
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  const filteredProducts = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.barcode && p.barcode.toLowerCase().includes(q)),
    );
  }, [products, query]);

  function addToCart(product) {
    setError('');
    setReceipt(null);
    if (Number(product.currentStock) <= 0) {
      setError(`"${product.name}" is out of stock.`);
      return false;
    }

    const existing = cart.find((item) => item.product.id === product.id);
    if (existing) {
      const nextQty = Number(existing.quantity) + 1;
      if (nextQty > Number(product.currentStock)) {
        setError(
          `Only ${product.currentStock} ${product.unitOfMeasure} of "${product.name}" available.`,
        );
        return false;
      }
      setCart((prev) =>
        prev.map((item) =>
          item.product.id === product.id
            ? { ...item, quantity: product.allowFractionalQty ? nextQty.toFixed(3) : String(nextQty) }
            : item,
        ),
      );
      return true;
    }

    setCart((prev) => [...prev, { product, quantity: String(Math.min(1, +product.currentStock)) }]);
    return true;
  }

  function updateQty(productId, value) {
    setCart((prev) =>
      prev.map((item) => (item.product.id === productId ? { ...item, quantity: value } : item)),
    );
  }

  function removeFromCart(productId) {
    setCart((prev) => prev.filter((item) => item.product.id !== productId));
  }

  const subtotal = useMemo(() => {
    return cart.reduce((sum, item) => {
      return sum + lineAmount(item);
    }, 0);
  }, [cart]);

  const total = Math.max(0, subtotal + (Number(taxAmount) || 0) - (Number(discountAmount) || 0));

  async function handleCheckout(e) {
    e.preventDefault();
    if (submitting || cart.length === 0) return;
    setError('');
    if (!customerName.trim()) return setError('Enter the customer name.');
    if (!/^(?:\+?91|0)?[6-9]\d{9}$/.test(customerPhone.replace(/[-\s()]/g, ''))) {
      return setError('Enter a valid Indian mobile number.');
    }
    setReceipt(null);
    setSubmitting(true);
    try {
      const payload = {
        customerName,
        customerPhone,
        paymentMethod,
        taxAmount: taxAmount || '0.00',
        discountAmount: canDiscount ? discountAmount || '0.00' : '0.00',
        notes: notes || null,
        items: cart.map((item) => ({
          productId: item.product.id,
          quantity: item.quantity,
        })),
      };
      const signature = JSON.stringify(payload);
      if (attempt.current?.signature !== signature) {
        attempt.current = { signature, phone, checkoutId: crypto.randomUUID() };
      }
      const data = await apiRequest('/sales', {
        method: 'POST',
        body: { ...payload, checkoutId: attempt.current.checkoutId },
      });
      if (!data?.sale?.id || !data.sale.saleNumber || !Array.isArray(data.sale.items)) {
        throw new Error('Missing sale confirmation');
      }
      attempt.current = null;
      setReceipt(data.sale);
      window.scrollTo(0, 0);
      setBasket(false);
      setLookup('');
      setCart([]);
      setCustomerName('');
      setCustomerPhone('');
      setDiscountAmount('0.00');
      setTaxAmount('0.00');
      setNotes('');
      await loadCatalog().catch(() => {
        setError('Sale completed. Refresh the page to update stock before the next sale.');
      });
    } catch (err) {
      setError(
        err.status >= 400 && err.status < 500
          ? err.message
          : 'Sale confirmation unavailable. Keep this page open and retry Complete sale without changing the basket or customer details.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  const phone = mobileDigits(customerPhone);
  useEffect(() => {
    if (!/^[6-9]\d{9}$/.test(phone)) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const { customers } = await apiRequest('/customers?includeInactive=true&q=' + phone);
        // A late lookup must not change the payload of a pending retry.
        if (!active || attempt.current?.phone === phone) return;
        const match = customers.find((c) => c.phone === '+91' + phone);
        if (match?.isActive) setCustomerName(match.fullName);
        setLookup(
          match ? (match.isActive ? 'Returning customer' : 'Inactive customer') : 'New customer',
        );
      } catch {
        if (active) setLookup('Lookup unavailable. Details will be checked at checkout.');
      }
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [phone]);
  const shown = filteredProducts.filter((p) => !category || category === p.category?.name);

  async function lookupAndAddBarcode(rawCode, { fallbackSingleMatch = false } = {}) {
    const code = String(rawCode ?? '').trim();
    if (!code) return;
    setError('');
    setReceipt(null);

    const lower = code.toLowerCase();
    let product = products.find(
      (p) =>
        (p.barcode && p.barcode.toLowerCase() === lower) ||
        (p.sku && p.sku.toLowerCase() === lower),
    );

    if (!product && fallbackSingleMatch && shown.length === 1) {
      product = shown[0];
    }

    if (!product) {
      try {
        const data = await apiRequest(`/products/barcode/${encodeURIComponent(code)}`);
        if (data?.product) {
          if (!data.product.isActive) {
            setError(`Product "${data.product.name}" (barcode ${code}) is inactive and cannot be sold.`);
            return;
          }
          product = data.product;
          setProducts((prev) =>
            prev.some((p) => p.id === product.id) ? prev : [...prev, product],
          );
        }
      } catch (err) {
        if (err.status === 404) {
          setError(`No product found for barcode "${code}". Check the barcode or add it under Products.`);
        } else {
          setError(err.message);
        }
        return;
      }
    }

    if (Number(product.currentStock) <= 0) {
      setError(`"${product.name}" is out of stock.`);
      return;
    }

    if (addToCart(product)) {
      notify(`Added ${product.name} to basket.`);
      setQuery('');
    }
  }

  // Global keyboard-wedge USB barcode scanner support (does not interfere with normal typing in inputs).
  useEffect(() => {
    function handleGlobalKeyDown(e) {
      if (submitting || e.ctrlKey || e.altKey || e.metaKey) return;

      const target = e.target;
      const tag = target?.tagName;
      const isEditable =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target?.isContentEditable;
      if (isEditable) return;

      const now = Date.now();
      const gap = now - scanBuffer.current.lastTime;

      if (e.key === 'Enter') {
        const code = scanBuffer.current.chars.trim();
        scanBuffer.current = { chars: '', lastTime: 0 };
        if (code.length >= 3) {
          e.preventDefault();
          lookupAndAddBarcode(code, { fallbackSingleMatch: false });
        }
        return;
      }

      if (e.key.length === 1) {
        if (gap > 100) {
          scanBuffer.current.chars = e.key;
        } else {
          scanBuffer.current.chars += e.key;
        }
        scanBuffer.current.lastTime = now;
      }
    }

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [products, cart, submitting]);

  function scan(e) {
    if (e.key !== 'Enter') return;
    const code = query.trim();
    if (!code) return;
    e.preventDefault();
    lookupAndAddBarcode(code, { fallbackSingleMatch: true });
  }
  function step(item, d) {
    const n = Number(item.quantity) + d;
    if (n > 0 && n <= +item.product.currentStock) updateQty(item.product.id, String(+n.toFixed(3)));
  }
  return (
    <div className="stack pos">
      {receipt && <article className="print-bill">
        <h2>INVENTIQ</h2>
        <b>{receipt.saleNumber}</b> · {new Date(receipt.completedAt).toLocaleString()}
        <p>{receipt.customer?.fullName || "Walk-in"} · {receipt.paymentMethod}</p>
        <hr />
        {receipt.items.map(item => <div className="spread" key={item.id}>
          <span>{item.product.name} · {+item.quantity} × {formatCurrency(item.unitPrice)}</span>
          <b>{formatCurrency(item.lineTotal)}</b>
        </div>)}
        <hr />
        <p>Subtotal {formatCurrency(receipt.subtotalAmount)}</p>
        <p>Discount {formatCurrency(receipt.discountAmount)}</p>
        <p>Tax {formatCurrency(receipt.taxAmount)}</p>
        <h3>Total {formatCurrency(receipt.totalAmount)}</h3>
      </article>}
      <div className="page-header">
        <div>
          <h2>Point of sale</h2>
          <p>Scan a barcode or choose a product to add it to the basket.</p>
        </div>
        <button
          className="btn btn-secondary basket-switch back"
          onClick={() => setBasket(!basket)}
          hidden={!basket}
        >
          Back to catalog
        </button>
      </div>
      {receipt && (
        <div role="status" className="alert-success spread">
          Sale {receipt.saleNumber} completed · {formatCurrency(receipt.totalAmount)} ·{' '}
          {receipt.paymentMethod}
          <button className="btn btn-secondary" onClick={() => window.print()}><Printer size={16} /> Print bill</button>
        </div>
      )}
      {error && (
        <div className="alert-error" role="alert">
          {error}
        </div>
      )}
      <div className={'pos-layout ' + (basket ? 'show-basket' : '')}>
        <fieldset disabled={submitting} className="stack catalog">
          <div className="toolbar">
            <SearchField
              icon={ScanBarcode}
              autoFocus
              placeholder="Search by name, SKU or barcode"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={scan}
            />
            <button
              className="btn btn-secondary"
              aria-label="List view"
              aria-pressed={list}
              onClick={() => toggle(!list)}
            >
              {list ? <LayoutGrid size={19} /> : <List size={19} />}
            </button>
          </div>
          <div className="chips">
            {['', ...new Set(products.map((p) => p.category?.name).filter(Boolean))].map((c) => (
              <button key={c} aria-pressed={category === c} onClick={() => filter(c)}>
                {c || 'All products'}
              </button>
            ))}
          </div>
          {loading ? (
            <Skeleton />
          ) : !shown.length ? (
            <div className="card empty">
              {products.length ? 'No matching products' : 'No products available'}
            </div>
          ) : (
            <div className={'tiles ' + (list ? 'list' : '')}>
              {shown.map((p) => (
                <button
                  className="card product"
                  key={p.id}
                  disabled={+p.currentStock <= 0}
                  onClick={() => addToCart(p)}
                >
                  <div className="spread">
                    <span className="tile green">
                      <Box size={19} />
                    </span>
                    <Badge value={stock(p)} />
                  </div>
                  <small>{p.category?.name}</small>
                  <b>{p.name}</b>
                  <small>
                    {p.sku} {p.barcode && '· ' + p.barcode}
                  </small>
                  <small>
                    {+p.currentStock} {p.unitOfMeasure} available
                  </small>
                  <div className="spread">
                    <strong>{formatCurrency(p.sellingPrice)}</strong>
                    <Plus size={21} />
                  </div>
                </button>
              ))}
            </div>
          )}
          <button
            className="basket-switch btn btn-primary"
            onClick={() => {
              setBasket(true);
              window.scrollTo(0, 0);
            }}
          >
            View basket ({cart.length}) · {formatCurrency(total)}
          </button>
        </fieldset>
        <form className="card basket" onSubmit={handleCheckout}>
          <fieldset disabled={submitting} className="stack">
            <div className="spread">
              <h3>
                <ShoppingBasket size={19} /> Basket · {cart.length}
              </h3>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    if (await confirm('Remove all products from the basket?')) setCart([]);
                  }}
                >
                  Clear
                </button>
              )}
            </div>
            {!cart.length ? (
              <div className="empty">
                <ShoppingBasket size={32} />
                <h3>Your basket is empty</h3>Select a product to get started.
              </div>
            ) : (
              cart.map((item) => {
                const p = item.product;
                return (
                  <div key={p.id} className="line">
                    <div className="spread">
                      <b>{p.name}</b>
                      <b>{formatCurrency(lineAmount(item))}</b>
                    </div>
                    <div className="spread">
                      <small>
                        {formatCurrency(p.sellingPrice)} / {p.unitOfMeasure}
                      </small>
                      <div className="qty">
                        <button
                          type="button"
                          disabled={+item.quantity <= 1}
                          aria-label={'Decrease ' + p.name}
                          onClick={() => step(item, -1)}
                        >
                          <Minus size={15} />
                        </button>
                        <input
                          type="number"
                          required
                          aria-label={'Quantity for ' + p.name}
                          min={p.allowFractionalQty ? '0.001' : '1'}
                          step={p.allowFractionalQty ? '0.001' : '1'}
                          max={p.currentStock}
                          value={item.quantity}
                          onChange={(e) => updateQty(p.id, e.target.value)}
                        />
                        <button
                          type="button"
                          disabled={+item.quantity + 1 > +p.currentStock}
                          aria-label={'Increase ' + p.name}
                          onClick={() => step(item, 1)}
                        >
                          <Plus size={15} />
                        </button>
                        <button
                          type="button"
                          aria-label={'Remove ' + p.name}
                          onClick={() => removeFromCart(p.id)}
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
            <div className="spread">
              <h3>Customer</h3>
              <small role="status">{lookup}</small>
            </div>
            <Field
              label="Phone number"
              required
              type="tel"
              maxLength={40}
              autoComplete="off"
              placeholder="Indian mobile number"
              value={customerPhone}
              onChange={(e) => {
                if (mobileDigits(e.target.value) !== phone) {
                  if (lookup === 'Returning customer') setCustomerName('');
                  setLookup('');
                }
                setCustomerPhone(e.target.value);
              }}
            />
            <Field
              label="Customer name"
              required
              maxLength={150}
              readOnly={lookup === 'Returning customer'}
              autoComplete="off"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
            />
            <h3>Payment method</h3>
            <div className="payments">
              {['CASH', 'CARD', 'MOBILE', 'OTHER'].map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={paymentMethod === v}
                  onClick={() => setPaymentMethod(v)}
                >
                  {v === 'MOBILE' ? 'UPI / Mobile' : v.toLowerCase()}
                </button>
              ))}
            </div>
            <div className="grid-2">
              <Field
                label="Tax"
                type="number"
                min="0"
                step="0.01"
                value={taxAmount}
                onChange={(e) => setTaxAmount(e.target.value)}
              />
              {canDiscount && (
                <Field
                  label="Discount"
                  type="number"
                  min="0"
                  step="0.01"
                  value={discountAmount}
                  onChange={(e) => setDiscountAmount(e.target.value)}
                />
              )}
            </div>
            <Field
              label="Notes"
              placeholder="Optional receipt note"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
            <div className="spread">
              Subtotal <b>{formatCurrency(subtotal)}</b>
            </div>
            <div className="pay stack">
              {error && <small className="alert-error">{error}</small>}
              <div className="spread">
                <h3>Total due</h3>
                <strong>{formatCurrency(total)}</strong>
              </div>
              <button
                className="btn btn-primary"
                disabled={!cart.length || submitting || lookup === 'Inactive customer'}
              >
                {submitting ? 'Completing sale…' : 'Complete sale'}
              </button>
            </div>
          </fieldset>
        </form>
      </div>
    </div>
  );
}
function lineAmount({ quantity, product }) {
  const units = BigInt(Math.round(Math.min(+quantity || 0, 1e9) * 1000));
  const cents = BigInt(Math.round(+product.sellingPrice * 100));
  return Number((units * cents + 500n) / 1000n) / 100;
}

function mobileDigits(text) {
  return text.replace(/[-\s()]/g, '').replace(/^(?:\+?91|0)(?=\d{10}$)/, '');
}
