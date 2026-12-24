import { Children, cloneElement, createContext, useContext, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, CheckCircle, Search, X, Plus } from 'lucide-react';
const Context = createContext(null);
export const useFeedback = () => useContext(Context);
export function Dialog({ title, close, children, drawer = false }) {
  const ref = useRef();
  useEffect(() => {
    const el = ref.current;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      className={drawer ? 'drawer' : ''}
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="spread">
        <h3>{title}</h3>
        <button aria-label="Close" onClick={close}>
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function Feedback({ children }) {
  const [question, ask] = useState(null),
    [toast, set] = useState(null);
  useEffect(() => {
    if (toast) {
      const id = setTimeout(() => set(null), 4000);
      return () => clearTimeout(id);
    }
  }, [toast]);
  function confirm(text) {
    return new Promise((resolve) => ask({ text, resolve }));
  }
  function done(answer) {
    question.resolve(answer);
    ask(null);
  }
  return (
    <Context.Provider value={{ confirm, notify: (text) => set({ text }) }}>
      {children}
      {question && (
        <Dialog title="Confirm action" close={() => done(false)}>
          <p>{question.text}</p>
          <div className="toolbar">
            <button className="btn btn-secondary" onClick={() => done(false)}>
              Cancel
            </button>
            <button className="btn btn-primary" onClick={() => done(true)}>
              Confirm
            </button>
          </div>
        </Dialog>
      )}
      {toast && (
        <div className="toast" role="status">
          <CheckCircle size={18} />
          {toast.text}
          <button aria-label="Dismiss" onClick={() => set(null)}>
            <X size={16} />
          </button>
        </div>
      )}
    </Context.Provider>
  );
}
export function AddButton({ children, ...props }) {
  return (
    <button className="btn btn-primary" {...props}>
      <Plus size={17} />
      {children}
    </button>
  );
}
export function SearchField({ icon: Icon = Search, ...props }) {
  return (
    <label className="finder">
      <Icon size={17} />
      <input aria-label={props.placeholder} type="search" {...props} />
    </label>
  );
}
export function Skeleton() {
  return (
    <div className="skeleton" role="status">
      Loading…
    </div>
  );
}
export function ErrorBox({ error }) {
  return error ? (
    <div role="alert" className="alert-error">
      {error}{' '}
      <button onClick={() => location.reload()} type="button">
        Reload page
      </button>
    </div>
  ) : null;
}
export function Badge({ value }) {
  return (
    <span
      className={
        'badge badge-' +
        (['Out of stock', 'VOIDED', 'Inactive', 'CANCELLED', 'EXPIRED'].includes(value)
          ? 'danger'
          : ['Low stock', 'DRAFT'].includes(value)
            ? 'warning'
            : 'success')
      }
    >
      {value}
    </span>
  );
}
export const stock = (p) =>
  +p.currentStock === 0 ? 'Out of stock' : +p.currentStock <= +p.reorderLevel ? 'Low stock' : 'In stock';
export function Field({ label, ...props }) {
  return (
    <label>
      {label}
      <input {...props} />
    </label>
  );
}
export function Stat({ title, value, icon: Icon, tone }) {
  return (
    <div className="stat-card">
      <div className="spread">
        <span className="stat-label">{title}</span>
        <span className={'tile ' + tone}>
          <Icon size={19} />
        </span>
      </div>
      <div className="stat-value">{value ?? '—'}</div>
    </div>
  );
}
export function Filter({ label, values, value, onChange }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">All {label}</option>
      {values.map((v) => (
        <option key={v}>{v}</option>
      ))}
    </select>
  );
}
export function DataTable({
  rows,
  columns,
  children,
  filters = {},
  search = 'Search records',
  initial = '',
  date,
}) {
  const [q, setQ] = useState(initial),
    [selected, select] = useState({}),
    [sort, setSort] = useState(null),
    [page, setPage] = useState(0),
    [size, resize] = useState(10),
    [range, setRange] = useState({});
  const cols = columns.filter(Boolean);
  function renderRow(record) {
    const row = children(record);
    return cloneElement(
      row,
      {},
      Children.toArray(row.props.children).map((cell, i) =>
        cloneElement(cell, { 'data-label': cols[i]?.[0] }),
      ),
    );
  }
  const items = rows.filter((r) => {
    if (date) {
      const d = new Date(date(r)).toLocaleDateString('sv-SE');
      if (d < range.From || d > range.To) return false;
    }
    return (
      Object.entries(filters).every(([k, get]) => !selected[k] || get(r) === selected[k]) &&
      (!q.trim() ||
        cols.some(([, get]) =>
          String(get?.(r) ?? '')
            .toLowerCase()
            .includes(q.trim().toLowerCase()),
        ))
    );
  });
  if (sort) {
    const get = cols[sort.index][1];
    items.sort((a, b) => {
      const x = get(a),
        y = get(b);
      return (
        sort.dir *
        (Number.isFinite(+x) && Number.isFinite(+y)
          ? x - y
          : String(x ?? '').localeCompare(String(y ?? ''), undefined, {
              numeric: true,
              sensitivity: 'base',
            }))
      );
    });
  }
  const last = Math.max(0, Math.ceil(items.length / size) - 1),
    current = Math.min(last, page);
  return (
    <section className="card stack records">
      <div className="toolbar filterbar" onChange={() => setPage(0)}>
        <SearchField placeholder={search} value={q} onChange={(e) => setQ(e.target.value)} />
        {Object.entries(filters).map(([k, get]) => (
          <Filter
            key={k}
            label={k}
            values={[...new Set(rows.map(get).filter(Boolean))]}
            value={selected[k] || ''}
            onChange={(v) => select({ ...selected, [k]: v })}
          />
        ))}
        {date &&
          ['From', 'To'].map((k) => (
            <label className="inline" key={k}>
              {k}
              <input
                type="date"
                value={range[k] || ''}
                onChange={(e) => setRange({ ...range, [k]: e.target.value || undefined })}
              />
            </label>
          ))}
        {(q || Object.values(selected).some(Boolean) || range.From || range.To) && (
          <button className="link" type="button" onClick={() => {
            setQ('');
            select({});
            setRange({});
            setPage(0);
          }}>
            <X size={15} /> Clear filters
          </button>
        )}
      </div>
      <div className="mobile mobile-sort">
        <select
          aria-label="Sort records"
          value={sort?.index ?? ''}
          onChange={(e) => {
            setPage(0);
            setSort(e.target.value === '' ? null : { index: +e.target.value, dir: 1 });
          }}
        >
          <option value="">Default order</option>
          {cols.map(
            ([key, get], index) =>
              get && (
                <option value={index} key={key}>
                  Sort by {key}
                </option>
              ),
          )}
        </select>
        <button
          className="btn btn-secondary"
          disabled={!sort}
          onClick={() => setSort({ ...sort, dir: -sort.dir })}
        >
          {sort?.dir === -1 ? 'Descending' : 'Ascending'}
        </button>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {cols.map(([name, get], index) => {
                const dir = sort?.index === index ? sort.dir : 0,
                  Icon = dir === 1 ? ArrowUp : dir ? ArrowDown : ArrowUpDown;
                return (
                  <th key={name} aria-sort={dir === 1 ? 'ascending' : dir ? 'descending' : undefined}>
                    {get ? (
                      <button
                        onClick={() => {
                          setSort({ index, dir: dir === 1 ? -1 : 1 });
                          setPage(0);
                        }}
                      >
                        {name}
                        <Icon size={13} />
                      </button>
                    ) : (
                      name
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>{items.slice(current * size, (current + 1) * size).map(renderRow)}</tbody>
        </table>
      </div>
      {!items.length && (
        <div className="empty">
          {rows.length ? 'No matches. Change your search or filters.' : 'No records yet.'}
        </div>
      )}
      <footer className="toolbar">
        <span>
          {items.length > 0 && `${current * size + 1}–${Math.min(items.length, (current + 1) * size)} of `}
          {items.length} {items.length === 1 ? 'record' : 'records'}
        </span>
        <span className="spacer" />
        <select
          aria-label="Rows per page"
          value={size}
          onChange={(e) => {
            resize(+e.target.value);
            setPage(0);
          }}
        >
          {[10, 25, 50].map((n) => (
            <option key={n} value={n}>
              {n} per page
            </option>
          ))}
        </select>
        <div className="pager">
          <button disabled={!current} onClick={() => setPage(current - 1)}>
            Previous
          </button>
          {current + 1} / {last + 1}
          <button disabled={current >= last} onClick={() => setPage(current + 1)}>
            Next
          </button>
        </div>
      </footer>
    </section>
  );
}
