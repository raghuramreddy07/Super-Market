import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../api/client';
import { AddButton, DataTable, Dialog, Field, ErrorBox, Skeleton, useFeedback } from '../components/UI';
export function DirectoryPage({ type }) {
  const [detail, setDetail] = useState(null);
  const category = type === 'categories',
    supplier = type === 'suppliers',
    title = type[0].toUpperCase() + type.slice(1);
  const noun = category ? 'category' : supplier ? 'supplier' : 'customer',
    name = supplier || category ? 'name' : 'fullName';
  const [rows, set] = useState(null),
    [error, fail] = useState(''),
    [open, toggle] = useState(false),
    [busy, wait] = useState(false);
  const { notify } = useFeedback();
  async function load() {
    const data = await apiRequest('/' + type);
    if (category) {
      const { products } = await apiRequest('/products');
      const counts = {};
      products.forEach((p) => (counts[p.categoryId] = (counts[p.categoryId] || 0) + 1));
      set(data.categories.map((c) => ({ ...c, count: counts[c.id] || 0 })));
    } else set(data[type]);
  }
  useEffect(() => {
    load().catch((e) => fail(e.message));
  }, [type]);
  async function submit(e) {
    e.preventDefault();
    wait(true);
    fail('');
    try {
      await apiRequest('/' + type, {
        method: 'POST',
        body: Object.fromEntries(new FormData(e.currentTarget)),
      });
      toggle(false);
      notify('Added ' + noun);
      await load();
    } catch (e) {
      fail(
        e.code === 'UNIQUE_VIOLATION'
          ? 'Already registered. Check the ' +
              (category ? 'category name' : 'phone number or email') +
              '.'
          : e.message,
      );
    } finally {
      wait(false);
    }
  }
  const columns = category
    ? [
        ['Category', (r) => r.name],
        ['Active products', (r) => r.count],
      ]
    : [
        ['Name', (r) => r[name]],
        ['Phone', (r) => r.phone],
        ['Email', (r) => r.email],
        ['Address', (r) => r.address],
      ];
  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h2>{title}</h2>
          <p>{category ? 'Organize your product catalog.' : 'Manage ' + noun + ' contact details.'}</p>
        </div>
        <AddButton
          onClick={() => {
            fail('');
            toggle(true);
          }}
        >
          Add {noun}
        </AddButton>
      </div>
      {open ? (
        <Dialog drawer title={'Add ' + noun} close={() => toggle(false)}>
          <form className="stack" onSubmit={submit}>
            <Field
              label={type === 'customers' ? 'Full name' : 'Name'}
              name={name}
              required
              maxLength={category ? 100 : 150}
              pattern=".*\S.*"
            />
            {!category && (
              <>
                <Field
                  label="Phone"
                  type="tel"
                  name="phone"
                  placeholder={supplier ? 'Contact number' : 'Indian mobile number'}
                  maxLength={40}
                />
                <Field label="Email" name="email" type="email" />
                <Field label="Address" name="address" maxLength={500} />
              </>
            )}
            <ErrorBox error={error} />
            <button className="btn btn-primary" disabled={busy}>
              Save {noun}
            </button>
          </form>
        </Dialog>
      ) : (
        <ErrorBox error={error} />
      )}
      {detail && (
        <Dialog drawer title={detail[name]} close={() => setDetail(null)}>
          <dl className="details">
            <dt>Phone</dt><dd>{detail.phone || '—'}</dd>
            <dt>Email</dt><dd>{detail.email || '—'}</dd>
            <dt>Address</dt><dd>{detail.address || '—'}</dd>
          </dl>
          <Link className="btn btn-primary" to={(supplier ? '/purchases?supplierId=' : '/sales?customerId=') + detail.id}>
            {supplier ? 'View supplier orders' : 'View purchase history'}
          </Link>
        </Dialog>
      )}
      {rows ? (
        <DataTable rows={rows} search={'Search ' + type} columns={[...columns, ['Activity']]}>
          {(r) => (
            <tr key={r.id}>
              {columns.map(([label, get]) => (
                <td key={label}>
                  {label === 'Name' ? (
                    <button className="link" onClick={() => setDetail(r)}>{get(r)}</button>
                  ) : get(r) ?? '—'}
                </td>
              ))}
              <td>
                <Link
                  to={
                    category
                      ? '/products?category=' + r.id
                      : (supplier ? '/purchases?supplierId=' : '/sales?customerId=') + r.id
                  }
                >
                  {category ? 'Products' : supplier ? 'Purchases' : 'Sales'} ↗
                </Link>
              </td>
            </tr>
          )}
        </DataTable>
      ) : (
        !error && <Skeleton />
      )}
    </div>
  );
}
