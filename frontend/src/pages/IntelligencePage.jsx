import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, RefreshCw, CalendarClock, TrendingUp } from 'lucide-react';
import { apiRequest } from '../api/client';
import { Skeleton } from '../components/UI';
import '../styles/intelligence.css';

const stamp = date => date ? new Date(date).toLocaleString('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
}) : 'No successful run';
const qty = value => value == null ? '—' : value.toLocaleString('en-IN', { maximumFractionDigits: 3 });
const columns = ['Product', '7 days', '30 days', 'Sellable', 'Incoming', 'Safety', 'Order', 'Reason'];
const methods = {
  observed_mean: 'Observed daily average', mean: 'Historical mean', weekday: 'Weekday averages',
  'ses_0.15': 'Exponential smoothing (0.15)', 'ses_0.4': 'Exponential smoothing (0.4)',
};
const statuses = { SUCCEEDED: 'Updated', RUNNING: 'Updating', FAILED: 'Update failed' };

function indicator(f) {
  if (f.status === 'no_sales') return 'No net sales recorded';
  if (f.status === 'insufficient') return f.days ? 'Refresh to recalculate' : 'No observed history';
  if (f.stage === 'preliminary') return 'Preliminary estimate – Very limited history';
  if (f.stage === 'early') return 'Early forecast – Limited history';
  return 'Forecast available – Sufficient history';
}

function historyLabel(f) {
  return f.sellingDays + ' selling ' + (f.sellingDays === 1 ? 'day' : 'days') +
    ' in ' + f.days + ' observed ' + (f.days === 1 ? 'day' : 'days');
}

function DemandChart({ row }) {
  const { forecast: f, product } = row;
  if (f.status !== 'available') {
    return <div className="intel-empty">
      <h3>{indicator(f)}</h3>
      <p>{f.status === 'no_sales' ? historyLabel(f) + '. Estimated demand is zero.'
        : f.days ? 'Refresh the forecast to update this saved estimate.'
          : 'No completed store sales were recorded during this product’s history.'}</p>
    </div>;
  }
  const peak = Math.max(...f.dailyPredictions.map(d => d.quantity), 0.001);
  return <>
    <div className="intel-confidence" data-stage={f.stage}>
      <b>{indicator(f)}</b> · {historyLabel(f)}
      {f.stage === 'preliminary' && <div>Low confidence. Review the estimate before ordering.</div>}
    </div>
    <div className="intel-metrics">
      {[[7, f.next7Days], [30, f.next30Days]].map(([days, amount]) =>
        <div key={days}><small>Next {days} days</small>
          <strong>{qty(amount)} <small>{product.unitOfMeasure}</small></strong></div>)}
      <div><small>Daily average</small><strong>{qty(f.averageDailyDemand)}</strong></div>
    </div>
    <figure className="intel-bars" aria-label="Daily forecast for seven days">
      {f.dailyPredictions.map(({ date, quantity }) => (
        <div key={date} title={date + ' · ' + qty(quantity)}>
          <b>{qty(quantity)}</b>
          <i style={{ height: (quantity / peak * 104) + 'px' }} />
          <small>{new Date(date).toLocaleDateString('en-IN', {
            timeZone: 'UTC', weekday: 'short', day: 'numeric',
          })}</small>
        </div>
      ))}
    </figure>
    <div className="intel-method">
      <b>{methods[f.model]}</b>
      {f.recentDailyDemand != null && <div>Last 7 observed days · {qty(f.recentDailyDemand)} {product.unitOfMeasure}/day</div>}
      {f.validation && <div>Mean absolute error over {f.validation.days} validation days · {qty(f.validation.mae)} {product.unitOfMeasure}/day
        {' '} (baseline {qty(f.validation.baselineMae)})</div>}
    </div>
  </>;
}

export function IntelligencePage() {
  const loaded = useRef(null);
  const [data, setData] = useState(null);
  const [status, setStatus] = useState(null);
  const [selected, select] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, reload] = useState(0);
  const [query, search] = useState('');
  const [ordersOnly, filter] = useState(false);

  useEffect(() => {
    let active = true, timer;
    async function load() {
      try {
        const info = await apiRequest('/intelligence/status');
        if (!active) return;
        setStatus(info);
        if (info.history[0]?.status === 'RUNNING') timer = setTimeout(load, 3000);
        if (loaded.current !== (info.lastSuccess?.id || 'empty')) {
          const latest = await apiRequest('/intelligence/latest');
          if (active) {
            loaded.current = latest.run?.id || 'empty';
            setData(latest);
          }
        }
        if (active) setError('');
      } catch (err) {
        if (active) setError(err.message);
      }
    }
    load();
    return () => { active = false; clearTimeout(timer); };
  }, [revision]);

  async function refresh() {
    setBusy(true);
    try {
      const { run } = await apiRequest('/intelligence/refresh', { method: 'POST' });
      setStatus(prev => ({ ...prev, history: [run] }));
      reload(n => n + 1);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const current = status?.history[0];
  const rows = data?.results || [];
  const orders = rows.filter(r => r.recommendation.suggested > 0);
  const visible = (ordersOnly ? orders : rows).filter(({ product }) =>
    (product.name + ' ' + product.sku).toLowerCase().includes(query.trim().toLowerCase()));
  const focus = rows.find(r => r.productId === selected) || orders[0] ||
    rows.find(r => r.forecast.status === 'available') || rows[0];

  return <div className="stack intelligence">
    <div className="spread">
      <h1>Inventory intelligence</h1>
      <button className="btn btn-primary" onClick={refresh} disabled={busy || current?.status === 'RUNNING'}>
        <RefreshCw size={16} /> {busy || current?.status === 'RUNNING' ? 'Updating…' : 'Refresh forecast'}
      </button>
    </div>
    {error && <div role="alert" className="alert-error">{error} <button onClick={() => reload(n => n + 1)}>Retry loading</button></div>}
    {!data && !error && <Skeleton />}
    {status && <div className="intel-status card">
      <b><CalendarClock size={18} /> {statuses[current?.status] || 'Awaiting first run'}</b>
      <span>{status.lastSuccess ? 'Last success · ' + stamp(status.lastSuccess.finishedAt) + ' IST' : 'No successful run'}</span>
      <span>Next update · {stamp(status.nextUpdate)} IST</span>
    </div>}
    {current?.status === 'FAILED' && <div role="alert" className="alert-error">
      {current.error} {data?.run && 'Showing the previous successful snapshot.'}
    </div>}
    {data && !focus && <div className="card intel-empty">{data.run ? 'No active products.' : 'No saved forecasts yet.'}</div>}
    {focus && <>
      <section className="card intel-chart">
        <div className="spread">
          <h2><TrendingUp size={21} /> Sales forecasting</h2>
          <select aria-label="Forecast product" value={focus.productId} onChange={e => select(e.target.value)}>
            {rows.map(r => <option key={r.productId} value={r.productId}>{r.product.name} · {r.product.sku}</option>)}
          </select>
        </div>
        <p>Forecast starts {data.run.day.slice(0, 10)} · Full days in IST</p>
        <DemandChart row={focus} />
      </section>
      <section className="card">
        <div className="spread">
          <h2>Smart purchase recommendations</h2>
          <Link className="btn btn-secondary" to="/purchases">Review purchases <ArrowUpRight size={16} /></Link>
        </div>
        <p>Stock at generation time. Incoming includes unconfirmed drafts. Verify quantities before ordering.</p>
        <div className="spread intel-tools">
          <input type="search" aria-label="Search products" placeholder="Search product or SKU" value={query} onChange={e => search(e.target.value)} />
          <label><input type="checkbox" checked={ordersOnly} onChange={e => filter(e.target.checked)} /> Needs replenishment ({orders.length})</label>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr>{columns.map(h => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>{visible.map(({ productId, product, forecast: f, recommendation: r }) =>
              <tr key={productId}>
                <td><button className="link" onClick={() => {
                  select(productId);
                  document.querySelector('.intel-chart')?.scrollIntoView({ block: 'center' });
                }}>{product.name}</button><small>{product.sku} · {product.unitOfMeasure}</small>
                  <small>{indicator(f)}</small>
                  {f.days > 0 && <small>{historyLabel(f)}</small>}
                </td>
                {[f.next7Days, f.next30Days, r.sellable, r.incoming, r.safety].map((n, i) => <td key={i} data-label={columns[i + 1]}>{qty(n)}</td>)}
                <td data-label="Order"><b className={r.suggested > 0 ? 'intel-order' : ''}>{qty(r.suggested)}</b></td>
                <td>{r.reason}</td>
              </tr>)}</tbody>
          </table>
        </div>
        {!visible.length && <p>No matching products.</p>}
      </section>
    </>}
  </div>;
}
