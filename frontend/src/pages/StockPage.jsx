import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiRequest } from '../api/client';
import { Badge, DataTable, ErrorBox, Skeleton, stock } from '../components/UI';

function movements([{ purchases }, { sales }, { returns }, { adjustments }]) {
  const rows = [];
  function add(type, date, ref, item, delta) {
    rows.push({ type, date, ref, product: item.product, delta, id: type + item.id });
  }
  for (const order of purchases) {
    if (order.status !== 'RECEIVED') continue;
    for (const item of order.items)
      add('Receipt', order.receivedAt, order.purchaseNumber, item, +item.quantity);
  }
  for (const sale of sales) {
    for (const item of sale.items) {
      add('Sale', sale.completedAt, sale.saleNumber, item, -item.quantity);
      if (sale.voidedAt) add('Void', sale.voidedAt, sale.saleNumber, item, +item.quantity);
    }
  }
  for (const ret of returns) {
    // Damaged returns already have a zero-delta adjustment.
    for (const item of ret.items)
      if (item.condition === 'GOOD') add('Return', ret.returnDate, ret.returnNumber, item, +item.quantity);
  }
  for (const a of adjustments) add(a.reason, a.createdAt, a.notes, a, +a.quantityDelta);
  return rows.sort((a, b) => new Date(b.date) - new Date(a.date));
}

export function StockPage({ history = false }) {
  const [params] = useSearchParams();
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const request = history
      ? Promise.all(['/purchases', '/sales', '/sales-returns', '/stock-adjustments']
          .map(path => apiRequest(path))).then(movements)
      : apiRequest('/products').then(data => data.products);
    request.then(setRows).catch(e => setError(e.message));
  }, [history]);

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h2>{history ? 'Stock movements' : 'Inventory'}</h2>
          <p>{history ? 'Receipts, sales, voids, returns and stock adjustments.' : 'On-hand stock and reorder levels for active products.'}</p>
        </div>
        <Link className="btn btn-primary" to="/adjustments">Stock adjustments</Link>
      </div>
      {error ? <ErrorBox error={error} /> : !rows ? <Skeleton /> : history ? (
        <DataTable rows={rows} date={r => r.date} initial={params.get('sku') || ''}
          search="Search product, SKU or reference"
          filters={{ types: r => r.type }}
          columns={[
            ['Date', r => r.date], ['Product', r => r.product.name], ['SKU', r => r.product.sku],
            ['Movement', r => r.type], ['Reference / notes', r => r.ref], ['Change', r => r.delta],
          ]}>
          {r => <tr key={r.id}>
            <td>{new Date(r.date).toLocaleString()}</td>
            <td><strong>{r.product.name}</strong></td>
            <td>{r.product.sku}</td>
            <td>{r.type}</td>
            <td>{r.ref || '—'}</td>
            <td className="num">
              <span className={'badge badge-' + (r.delta > 0 ? 'success' : r.delta < 0 ? 'warning' : 'info')}>
                {r.delta > 0 && '+'}{r.delta} {r.product.unitOfMeasure}
              </span>
            </td>
          </tr>}
        </DataTable>
      ) : (
        <DataTable rows={rows} search="Search product, SKU or barcode"
          filters={{ categories: p => p.category?.name, 'stock levels': stock }}
          columns={[
            ['Product', p => p.name], ['SKU / Barcode', p => p.sku + ' ' + (p.barcode || '')],
            ['On hand', p => p.currentStock], ['Reorder at', p => p.reorderLevel],
            ['Status', stock], ['History'],
          ]}>
          {p => <tr key={p.id}>
            <td><strong>{p.name}</strong><small>{p.category?.name}</small></td>
            <td>{p.sku}<small>{p.barcode}</small></td>
            <td>{+p.currentStock} {p.unitOfMeasure}</td>
            <td>{+p.reorderLevel}</td>
            <td><Badge value={stock(p)} /></td>
            <td><Link to={'/movements?sku=' + encodeURIComponent(p.sku)}>Movements ↗</Link></td>
          </tr>}
        </DataTable>
      )}
    </div>
  );
}
