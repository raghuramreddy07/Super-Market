import { Trend } from './DashboardPage';
import { Link } from 'react-router-dom';
import { Skeleton, ErrorBox } from '../components/UI';
import { useEffect, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

export function ReportsPage() {
  const { user, formatCurrency } = useAuth();
  const isManager = user.role === 'MANAGER';

  const [overview, setOverview] = useState(null);
  const [salesSummary, setSalesSummary] = useState(null);
  const [adjustmentsSummary, setAdjustmentsSummary] = useState(null);
  const [error, setError] = useState('');

  const [period, changePeriod] = useState('0');
  useEffect(() => {
    let active = true;
    setError('');
    setOverview(null);
    const start = new Date();
    start.setDate(start.getDate() - Number(period) + 1);
    start.setHours(0, 0, 0, 0);
    const query = period === '0' ? '' : '?from=' + encodeURIComponent(start.toISOString());
    async function load() {
      const requests = [
        apiRequest('/reports/overview'),
        apiRequest('/reports/adjustments-summary' + query),
      ];
      if (isManager) {
        requests.push(apiRequest('/reports/sales-summary' + query));
      }
      const [ov, adj, sales] = await Promise.all(requests);
      if (!active) return;
      setOverview(ov);
      setAdjustmentsSummary(adj);
      if (sales) setSalesSummary(sales);
    }
    load().catch((err) => active && setError(err.message));
    return () => {
      active = false;
    };
  }, [isManager, period]);

  if (error) return <ErrorBox error={error} />;
  if (!overview) return <Skeleton />;
  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h2>Inventory &amp; sales reports</h2>
          <p>Low-stock alerts, shrinkage breakdown, and store performance.</p>
        </div>
        <label>
          Sales & adjustment period
          <select value={period} onChange={(e) => changePeriod(e.target.value)}>
            <option value="0">All time</option>
            <option value="1">Today</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
          </select>
        </label>
      </div>

      {overview && (
        <div className="grid-4">
          <div className="stat-card">
            <div className="stat-label">Active Products</div>
            <div className="stat-value num">{overview.activeProductsCount}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Low Stock Alerts</div>
            <div
              className="stat-value num"
              style={{ color: overview.lowStockCount > 0 ? 'var(--warning)' : undefined }}
            >
              {overview.lowStockCount}
            </div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Pending Draft POs</div>
            <div className="stat-value num">{overview.pendingDraftPurchasesCount}</div>
          </div>
          {isManager && (
            <div className="stat-card">
              <div className="stat-label">Today&apos;s Revenue</div>
              <div className="stat-value num">{formatCurrency(overview.todayRevenue)}</div>
            </div>
          )}
        </div>
      )}

      {isManager && salesSummary && overview && (
        <div className="grid-4">
          <div className="stat-card">
            <div className="stat-label">Stock Cost Valuation</div>
            <div className="stat-value num">{formatCurrency(overview.costValuation)}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Stock Retail Value</div>
            <div className="stat-value num">{formatCurrency(overview.retailValuation)}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Total Sales Revenue</div>
            <div className="stat-value num">{formatCurrency(salesSummary.grossRevenue)}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Gross profit</div>
            <div className="stat-value num">{formatCurrency(salesSummary.estimatedGrossProfit)}</div>
            <small>Cost of goods sold · {formatCurrency(salesSummary.estimatedCost)}</small>
          </div>
        </div>
      )}

      <div className="grid-2">
        <div className="card stack">
          <h3 style={{ margin: 0 }}>Low-Stock Products</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Category</th>
                  <th>Stock</th>
                  <th>Reorder Level</th>
                </tr>
              </thead>
              <tbody>
                {(overview?.lowStockProducts || []).map((p) => (
                  <tr key={p.id}>
                    <td>
                      <strong>{p.name}</strong>
                      <div className="mono" style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                        {p.sku}
                      </div>
                    </td>
                    <td>{p.categoryName}</td>
                    <td className="num">
                      <span className="badge badge-warning">
                        {p.currentStock} {p.unitOfMeasure}
                      </span>
                    </td>
                    <td className="num">{p.reorderLevel}</td>
                  </tr>
                ))}
                {(overview?.lowStockProducts || []).length === 0 && (
                  <tr>
                    <td colSpan={4} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
                      All active products are above reorder level.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card stack">
          <h3 style={{ margin: 0 }}>Stock adjustments by Reason</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Reason</th>
                  <th>Entries</th>
                  <th>Net Quantity Delta</th>
                </tr>
              </thead>
              <tbody>
                {(adjustmentsSummary?.byReason || []).map((row) => (
                  <tr key={row.reason}>
                    <td>
                      <span className="badge badge-warning">{row.reason}</span>
                    </td>
                    <td className="num">{row.count}</td>
                    <td className="num">{row.netQuantityDelta}</td>
                  </tr>
                ))}
                {(adjustmentsSummary?.byReason || []).length === 0 && (
                  <tr>
                    <td colSpan={3} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
                      No adjustments recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <ActivityTrends />
      {isManager && salesSummary && (
        <div className="grid-2">
          <div className="card stack">
            <h3 style={{ margin: 0 }}>Top Selling Products</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Qty Sold</th>
                    <th>Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {salesSummary.topProducts.map((p) => (
                    <tr key={p.productId}>
                      <td>
                        <strong>{p.name}</strong>
                        <meter
                          aria-label={p.name + ' revenue'}
                          min="0"
                          max={Math.max(1, +salesSummary.topProducts[0].revenue)}
                          value={p.revenue}
                        />
                      </td>
                      <td className="num">{p.quantitySold}</td>
                      <td className="num">{formatCurrency(p.revenue)}</td>
                    </tr>
                  ))}
                  {salesSummary.topProducts.length === 0 && (
                    <tr>
                      <td colSpan={3} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
                        No completed sales yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card stack">
            <h3 style={{ margin: 0 }}>Payment Method Breakdown</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Method</th>
                    <th>Sales Count</th>
                    <th>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {salesSummary.paymentBreakdown.map((pm) => (
                    <tr key={pm.paymentMethod}>
                      <td>
                        <span className="badge badge-info">{pm.paymentMethod}</span>
                        <meter
                          aria-label={pm.paymentMethod + ' share'}
                          min="0"
                          max={Math.max(1, +salesSummary.grossRevenue)}
                          value={pm.total}
                        />
                      </td>
                      <td className="num">{pm.count}</td>
                      <td className="num">{formatCurrency(pm.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ActivityTrends() {
  const [activity, setActivity] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    Promise.all([apiRequest('/sales'), apiRequest('/purchases')])
      .then(([{ sales }, { purchases }]) => setActivity({ sales, purchases }))
      .catch(e => setError(e.message));
  }, []);
  if (error) return <ErrorBox error={error} />;
  if (!activity) return <Skeleton />;
  const suppliers = new Map();
  for (const order of activity.purchases) {
    if (order.status !== 'RECEIVED') continue;
    const { id, name } = order.supplier;
    const count = (suppliers.get(id)?.count || 0) + 1;
    suppliers.set(id, { id, name, count });
  }
  const leaders = [...suppliers.values()].sort((a,b) => b.count - a.count).slice(0, 5);
  return (
    <>
      <div className="grid-2">
        <Trend sales={activity.sales} />
        <Trend purchases={activity.purchases} />
      </div>
      {leaders.length > 0 && <section className="card stack">
        <h3>Top suppliers by orders received · All time</h3>
        {leaders.map(s => <div key={s.id} className="spread">
          <Link to={'/purchases?supplierId=' + s.id}>{s.name}</Link>
          <b>{s.count}</b>
          <meter aria-label={s.name} value={s.count} max={leaders[0].count} />
        </div>)}
      </section>}
    </>
  );
}
