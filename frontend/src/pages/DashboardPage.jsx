import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Package,
  Wallet,
  Receipt,
  ChartNoAxesCombined,
  ShoppingCart,
  AlertTriangle,
  Truck,
  PackageX,
  ArrowUpRight,
} from 'lucide-react';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { Badge, Stat, Skeleton, ErrorBox } from '../components/UI';

export function Trend({ sales, purchases }) {
  const [days, setDays] = useState(7);
  const { user, formatCurrency } = useAuth();
  const manager = user.role === 'MANAGER';
  const format = (v) => (manager ? formatCurrency(v / 100) : v + (purchases ? ' receipts' : ' sales'));
  const dates = Array.from({ length: days }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - days + i + 1);
    return d;
  });
  const totals = new Map(dates.map((d) => [d.toDateString(), 0]));
  for (const s of purchases ?? sales) {
    const key = new Date(purchases ? s.receivedAt : s.completedAt).toDateString();
    if (s.status === (purchases ? 'RECEIVED' : 'COMPLETED') && totals.has(key))
      totals.set(key, totals.get(key) + (manager ? Math.round(Number(s.totalAmount) * 100) : 1));
  }
  const values = [...totals.values()],
    peak = Math.max(...values, 1);
  return (
    <section className="card stack trend">
      <div className="spread">
        <h3>{purchases ? (manager ? 'Purchases received' : 'Purchase receipts') : manager ? 'Sales revenue' : 'Completed sales'}</h3>
        <select aria-label={purchases ? 'Purchase period' : 'Sales period'} value={days} onChange={(e) => setDays(+e.target.value)}>
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
        </select>
      </div>
      <strong className="stat-value">{format(values.reduce((a, b) => a + b, 0))}</strong>
      {!values.some(Boolean) && (
        <small>No recorded {purchases ? 'receipts' : 'sales'} for this period.</small>
      )}
      <div className="plot">
        {values.map((v, i) => {
          const label = dates[i].toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
          return (
            <div
              key={i}
              tabIndex={0}
              role="img"
              aria-label={label + ' ' + format(v)}
              data-tip={label + ' · ' + format(v)}
            >
              <i style={{ height: (100 * v) / peak + '%' }} />
              <small>
                {days === 7
                  ? dates[i].toLocaleDateString('en', { weekday: 'short' })
                  : i % 6 === 0
                    ? dates[i].getDate()
                    : ''}
              </small>
            </div>
          );
        })}
      </div>
    </section>
  );
}
function List({ title, path, rows }) {
  return (
    <section className="card stack">
      <div className="spread">
        <h3>{title}</h3>
        <Link to={path}>
          View all <ArrowUpRight size={14} />
        </Link>
      </div>
      {rows.length ? (
        rows.slice(0, 5).map(([key, name, hint, status, amount]) => (
          <div key={key} className="entry">
            <div>
              <b>{name}</b>
              <small>{hint}</small>
            </div>
            <Badge value={status} />
            <b>{amount}</b>
          </div>
        ))
      ) : (
        <div className="empty">Nothing to show yet</div>
      )}
    </section>
  );
}
export function DashboardPage() {
  const [expiring, setExpiring] = useState('…');
  const [data, set] = useState(null),
    [error, fail] = useState('');
  const { user, formatCurrency: money } = useAuth();
  useEffect(() => {
    apiRequest('/expiry').then(({ items }) => {
      const due = items.filter(i => ['URGENT', 'EXPIRES_TODAY', 'EXPIRING_SOON'].includes(i.status));
      setExpiring(new Set(due.map(i => i.productId)).size);
    }).catch(() => setExpiring('Unavailable'));
    Promise.all(['/reports/overview', '/sales', '/purchases'].map((p) => apiRequest(p)))
      .then(set)
      .catch((e) => fail(e.message));
  }, []);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Skeleton />;
  const [o, { sales }, { purchases }] = data,
    manager = user.role === 'MANAGER';
  const out = o.lowStockProducts.filter((p) => +p.currentStock === 0).length;
  const counts = [o.activeProductsCount - o.lowStockCount, o.lowStockCount - out, out],
    n = o.activeProductsCount || 1;
  const metrics = [
    ['Active products', o.activeProductsCount, Package, 'green'],
    ...(manager
      ? [
          ['Inventory value', money(o.costValuation), Wallet, 'blue'],
          ["Today's sales", o.todaySalesCount, Receipt, 'purple'],
          ["Today's revenue", money(o.todayRevenue), ChartNoAxesCombined, 'amber'],
        ]
      : [
          ['Low stock', counts[1], AlertTriangle, 'amber'],
          ['Out of stock', out, PackageX, 'purple'],
          ['Draft purchases', o.pendingDraftPurchasesCount, Truck, 'blue'],
        ]),
  ];
  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h2>Store overview</h2>
          <p>Welcome back, {user.fullName.split(' ')[0]}. Here’s what’s happening today.</p>
        </div>
        <div className="toolbar">
          <Link className="btn btn-secondary" to="/purchases?new=1">
            <Truck size={17} />
            New purchase
          </Link>
          <Link className="btn btn-primary" to="/pos">
            <ShoppingCart size={17} />
            Open POS
          </Link>
        </div>
      </div>
      <div className="grid-4">
        {metrics.map(([title, value, icon, tone]) => (
          <Stat key={title} {...{ title, value, icon, tone }} />
        ))}
      </div>
      <nav className="insights card" aria-label="Operations">
        <Link to="/purchases">Total purchase orders <b>{purchases.length}</b><ArrowUpRight size={15} /></Link>
        <Link to="/products?low=1">At or below reorder level <b>{o.lowStockCount}</b><ArrowUpRight size={15} /></Link>
        <Link to="/expiry?status=DUE">Expiring within 30 days <b>{expiring}</b><ArrowUpRight size={15} /></Link>
      </nav>
      <div className="dash">
        <Trend sales={sales} />
        <section className="card stack">
          <div className="spread">
            <h3>Stock overview</h3>
            <Link to="/inventory">Inventory ↗</Link>
          </div>
          <div
            className="ring"
            style={{
              background: o.activeProductsCount
                ? 'conic-gradient(#264657 ' +
                  (counts[0] * 100) / n +
                  '%,#D8BD88 0 ' +
                  ((n - out) * 100) / n +
                  '%,#db5959 0)'
                : '#eee',
            }}
          >
            <div>
              <strong>{o.activeProductsCount}</strong>
              <small>Products</small>
            </div>
          </div>
          <div className="legend">
            {['In stock', 'Low stock', 'Out of stock'].map((v, i) => (
              <div key={v}>
                <small>{v}</small>
                <b>{counts[i]}</b>
              </div>
            ))}
          </div>
        </section>
        <List
          title="Recent sales"
          path="/sales"
          rows={sales.map((s) => [
            s.id,
            s.customer?.fullName || 'Walk-in',
            s.saleNumber,
            s.status,
            money(s.totalAmount),
          ])}
        />
        <List
          title="Stock alerts"
          path="/products?low=1"
          rows={o.lowStockProducts.map((p) => [
            p.id,
            p.name,
            p.sku,
            +p.currentStock ? 'Low stock' : 'Out of stock',
            +p.currentStock + ' ' + p.unitOfMeasure,
          ])}
        />
      </div>
      <List
        title={'Recent purchases · ' + o.pendingDraftPurchasesCount + ' pending'}
        path="/purchases"
        rows={purchases.map((p) => [
          p.id,
          p.supplier.name,
          p.purchaseNumber,
          p.status,
          money(p.totalAmount),
        ])}
      />
    </div>
  );
}
