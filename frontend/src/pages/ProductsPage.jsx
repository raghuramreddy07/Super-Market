import {
  DataTable,
  Dialog,
  AddButton,
  Skeleton,
  ErrorBox,
  useFeedback,
  stock,
  Badge,
} from '../components/UI';
import { Link, useSearchParams } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

const emptyProductForm = {
  categoryId: '',
  sku: '',
  barcode: '',
  name: '',
  unitOfMeasure: 'unit',
  allowFractionalQty: false,
  costPrice: '0.00',
  sellingPrice: '',
  reorderLevel: '5',
};

export function ProductsPage() {
  const [detail, setDetail] = useState(null);
  const [params] = useSearchParams();
  const [open, toggle] = useState(params.has('new'));
  const [loading, wait] = useState(true);
  const { notify, confirm } = useFeedback();
  const [busy, working] = useState(false);

  const { user, formatCurrency } = useAuth();
  const canEdit = user.role === 'MANAGER' || user.role === 'STAFF';
  const canArchive = user.role === 'MANAGER';
  const showCost = user.role === 'MANAGER';

  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [editingId, setEditingId] = useState(null);
  const [productForm, setProductForm] = useState(emptyProductForm);
  const [error, setError] = useState('');

  async function loadAll() {
    const [prodData, catData] = await Promise.all([
      apiRequest('/products?includeInactive=true'),
      apiRequest('/categories'),
    ]);
    setProducts(prodData.products);
    setCategories(catData.categories);
    setProductForm((prev) =>
      prev.categoryId || catData.categories.length === 0
        ? prev
        : { ...prev, categoryId: catData.categories[0].id },
    );
  }

  useEffect(() => {
    loadAll()
      .catch((err) => setError(err.message))
      .finally(() => wait(false));
  }, []);

  async function handleSaveProduct(e) {
    e.preventDefault();
    setError('');

    working(true);
    try {
      const body = {
        ...productForm,
        sku: productForm.sku.trim() || undefined,
        barcode: productForm.barcode.trim() || null,
      };
      if (editingId) {
        delete body.costPrice;
        await apiRequest(`/products/${editingId}`, { method: 'PATCH', body });
        notify('Product updated.');
      } else {
        await apiRequest('/products', { method: 'POST', body });
        notify('Product created with initial stock 0 (receive a purchase to add stock).');
      }
      toggle(false);
      setEditingId(null);
      setProductForm({ ...emptyProductForm, categoryId: categories[0]?.id || '' });
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      working(false);
    }
  }

  async function toggleArchive(product) {
    if (!(await confirm((product.isActive ? 'Archive ' : 'Activate ') + product.name + '?'))) return;
    setError('');
    working(true);
    try {
      await apiRequest(`/products/${product.id}/status`, {
        method: 'PATCH',
        body: { isActive: !product.isActive },
      });
      notify('Product status updated');
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      working(false);
    }
  }

  function startEdit(p) {
    setError('');
    toggle(true);
    setEditingId(p.id);
    setProductForm({
      categoryId: p.categoryId,
      sku: p.sku,
      barcode: p.barcode || '',
      name: p.name,
      unitOfMeasure: p.unitOfMeasure,
      allowFractionalQty: p.allowFractionalQty,
      costPrice: p.costPrice || '0.00',
      sellingPrice: p.sellingPrice,
      reorderLevel: p.reorderLevel,
    });
  }

  if (loading) return <Skeleton />;
  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h2>Products</h2>
          <p>
            {products.filter((p) => p.isActive).length} active ·{' '}
            {products.filter((p) => p.isActive && stock(p) === 'Low stock').length} low stock ·{' '}
            {products.filter((p) => p.isActive && !+p.currentStock).length} out of stock
          </p>
        </div>
        <Link to="/categories">Manage categories ↗</Link>
        <AddButton
          onClick={() => {
            setEditingId(null);
            setProductForm({ ...emptyProductForm, categoryId: categories[0]?.id || '' });
            setError('');
            toggle(true);
          }}
        >
          Add product
        </AddButton>
      </div>
      {open ? (
        <Dialog
          drawer
          title={editingId ? 'Edit product' : 'Add product'}
          close={() => {
            setError('');
            toggle(false);
          }}
        >
          <fieldset disabled={busy} className="stack">
            <form className="stack" onSubmit={handleSaveProduct}>
              <div className="grid-2">
                <label>
                  Product Name
                  <input
                    required
                    value={productForm.name}
                    onChange={(e) => setProductForm({ ...productForm, name: e.target.value })}
                  />
                </label>
                <label>
                  Category
                  <select
                    required
                    value={productForm.categoryId}
                    onChange={(e) => setProductForm({ ...productForm, categoryId: e.target.value })}
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  SKU (optional — auto-generated)
                  <input
                    value={productForm.sku}
                    onChange={(e) => setProductForm({ ...productForm, sku: e.target.value })}
                  />
                </label>
                <label>
                  Barcode (optional — scan or type)
                  <input
                    placeholder="Scan USB barcode or enter manually"
                    autoComplete="off"
                    value={productForm.barcode}
                    onChange={(e) => {
                      setError('');
                      setProductForm({ ...productForm, barcode: e.target.value });
                    }}
                    onKeyDown={(e) => {
                      // USB barcode scanners send Enter after digits; avoid submitting the form prematurely.
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        setProductForm((prev) => ({ ...prev, barcode: prev.barcode.trim() }));
                      }
                    }}
                  />
                  <small>Must be unique if provided. Leave blank for products without barcodes.</small>
                </label>
                <label>
                  Unit (unit, kg, l, pack)
                  <input
                    required
                    value={productForm.unitOfMeasure}
                    onChange={(e) => setProductForm({ ...productForm, unitOfMeasure: e.target.value })}
                  />
                </label>
                <label>
                  Reorder Level
                  <input
                    type="number"
                    min="0"
                    step={productForm.allowFractionalQty ? '0.001' : '1'}
                    value={productForm.reorderLevel}
                    onChange={(e) => setProductForm({ ...productForm, reorderLevel: e.target.value })}
                  />
                </label>
                {(!editingId || showCost) && (
                  <label>
                    {editingId ? 'Weighted average cost' : 'Initial cost'}
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      disabled={Boolean(editingId)}
                      value={productForm.costPrice}
                      onChange={(e) => setProductForm({ ...productForm, costPrice: e.target.value })}
                    />
                  </label>
                )}
                <label>
                  Selling Price
                  <input
                    required
                    type="number"
                    min="0"
                    step="0.01"
                    value={productForm.sellingPrice}
                    onChange={(e) => setProductForm({ ...productForm, sellingPrice: e.target.value })}
                  />
                </label>
              </div>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={productForm.allowFractionalQty}
                  onChange={(e) =>
                    setProductForm({ ...productForm, allowFractionalQty: e.target.checked })
                  }
                />
                Allow fractional quantities (e.g., weighted kg/L items)
              </label>
              <div className="toolbar">
                <button type="submit" className="btn btn-primary">
                  {editingId ? 'Save Changes' : 'Create Product'}
                </button>
                {editingId && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => {
                      toggle(false);
                      setEditingId(null);
                      setProductForm({ ...emptyProductForm, categoryId: categories[0]?.id || '' });
                    }}
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>
            <ErrorBox error={error} />
          </fieldset>
        </Dialog>
      ) : (
        <ErrorBox error={error} />
      )}
      {detail && (
        <Dialog drawer title={detail.name} close={() => setDetail(null)}>
          <div className="stack">
            <Badge value={detail.isActive ? stock(detail) : 'Inactive'} />
            <dl className="details">
              <dt>Category</dt><dd>{detail.category?.name || '—'}</dd>
              <dt>SKU</dt><dd>{detail.sku}</dd>
              <dt>Barcode</dt><dd>{detail.barcode || 'Not assigned'}</dd>
              <dt>On hand</dt><dd>{+detail.currentStock} {detail.unitOfMeasure}</dd>
              <dt>Reorder at</dt><dd>{+detail.reorderLevel} {detail.unitOfMeasure}</dd>
              <dt>Selling price</dt><dd>{formatCurrency(detail.sellingPrice)}</dd>
              {showCost && <><dt>Average cost</dt><dd>{formatCurrency(detail.costPrice)}</dd></>}
            </dl>
            <Link className="btn btn-primary" to={'/movements?sku=' + encodeURIComponent(detail.sku)}>
              View stock movements
            </Link>
          </div>
        </Dialog>
      )}
      {params.size > 0 && !params.has('new') && <Link to={location.pathname}>Clear linked filter</Link>}
      <fieldset disabled={busy}>
        <DataTable
          rows={products.filter(
            (p) =>
              (!params.has('low') || (p.isActive && stock(p) !== 'In stock')) &&
              (!params.has('category') || p.categoryId === params.get('category')),
          )}
          columns={[
            ['Product', (p) => p.name],
            ['Category', (p) => p.category?.name],
            ['SKU / Barcode', (p) => p.sku + ' ' + (p.barcode || '')],
            showCost && ['Avg. cost', (p) => p.costPrice],
            ['Price', (p) => p.sellingPrice],
            ['Stock', (p) => p.currentStock],
            ['Reorder', (p) => p.reorderLevel],
            ['Actions'],
          ]}
          filters={{
            categories: (p) => p.category?.name,
            'stock levels': (p) => (p.isActive ? stock(p) : 'Inactive'),
          }}
          search="Search name, category, SKU or barcode"
        >
          {(p) => (
            <tr key={p.id}>
              <td>
                <button type="button" className="link" onClick={() => setDetail(p)}>{p.name}</button>
              </td>
              <td>{p.category?.name}</td>
              <td className="mono" style={{ fontSize: '0.82rem' }}>
                {p.sku}
                {p.barcode ? <div>{p.barcode}</div> : null}
              </td>
              {showCost && <td className="num">{formatCurrency(p.costPrice)}</td>}
              <td className="num">{formatCurrency(p.sellingPrice)}</td>
              <td className="num">
                <Badge value={p.isActive ? stock(p) : 'Inactive'} /> {+p.currentStock}{' '}
                {p.unitOfMeasure}{' '}
              </td>
              <td className="num">{p.reorderLevel}</td>
              {canEdit && (
                <td>
                  <div className="toolbar">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => startEdit(p)}
                    >
                      Edit
                    </button>
                    {canArchive && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => toggleArchive(p)}
                      >
                        {p.isActive ? 'Archive' : 'Activate'}
                      </button>
                    )}
                  </div>
                </td>
              )}
            </tr>
          )}
        </DataTable>
      </fieldset>
    </div>
  );
}
