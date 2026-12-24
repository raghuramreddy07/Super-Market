import {
  BarChart3,
  CalendarClock,
  ClipboardList,
  LogOut,
  Package,
  RotateCcw,
  ShoppingCart,
  SlidersHorizontal,
  Truck,
  Users,
  Receipt,
  LayoutDashboard,
  Shapes,
  Contact,
  PanelLeft,
  ArrowLeftRight,
  Warehouse,
  ChevronDown,
  CalendarDays,
  Menu,
  WalletCards,
  X,
} from 'lucide-react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useState, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import { AiAssistant } from './AiAssistant';
import { NotificationBell } from './NotificationBell';
import { Feedback } from './UI';
const groups = [
  [
    'Workspace',
    ['dashboard', 'Overview', LayoutDashboard],
    ['pos', 'POS / Billing', ShoppingCart],
    ['sales', 'Sales history', Receipt],
    ['returns', 'Returns & refunds', RotateCcw],
  ],
  [
    'Stock',
    ['inventory', 'Inventory', Warehouse],
    ['movements', 'Stock movements', ArrowLeftRight],
    ['products', 'Products', Package],
    ['categories', 'Categories', Shapes],
    ['purchases', 'Purchases', ClipboardList],
    ['expiry', 'Expiry management', CalendarClock],
    ['adjustments', 'Adjustments', SlidersHorizontal],
  ],
  ['Directory', ['suppliers', 'Suppliers', Truck], ['customers', 'Customers', Contact]],
  [
    'Management',
    ['payments', 'Supplier balances', WalletCards],
    ['reports', 'Reports', BarChart3],
    ['users', 'Users & invites', Users],
  ],
];
export function Brand() {
  return (
    <div className="brand">
      <img src="/inventiq.png" alt="Inventiq — Inventory Intelligence" />
    </div>
  );
}
function Sidebar({ close }) {
  const { user, logout } = useAuth();
  return (
    <aside className="sidebar">
      <Brand />
      {close && (
        <button className="close-nav" aria-label="Close navigation" onClick={close}>
          <X />
        </button>
      )}
      <nav className="nav-list">
        {groups.map(([title, ...links]) => (
          <section key={title}>
            <small>{title}</small>
            {links.map(([path, name, Icon]) =>
              (path === 'users' || path === 'payments') && user.role !== 'MANAGER' ? null : (
                <NavLink key={path} title={name} className="nav-link" to={'/' + path} onClick={close}>
                  <Icon size={18} />
                  <span>{name}</span>
                </NavLink>
              ),
            )}
          </section>
        ))}
      </nav>
      <button className="nav-link" title="Sign out" onClick={logout}>
        <LogOut size={18} />
        <span>Sign out</span>
      </button>
    </aside>
  );
}
function usePreference(key) {
  const [enabled, setEnabled] = useState(() => {
    try { return localStorage.getItem(key) === 'true'; }
    catch { return false; }
  });
  return [enabled, value => {
    setEnabled(value);
    try { localStorage.setItem(key, String(value)); }
    catch { /* Keep preferences in memory when storage is unavailable. */ }
  }];
}

export function AppLayout() {
  const { user, logout } = useAuth(),
    { pathname } = useLocation(),
    drawer = useRef(null);
  const [compact, toggle] = usePreference('inventiq.compact');
  const [dense, setDense] = usePreference('inventiq.dense');
  const group = groups.find((g) => g.slice(1).some(([p]) => '/' + p === pathname));
  return (
    <div data-density={dense ? 'dense' : 'normal'} className={'app-shell ' + (compact ? 'compact' : '')}>
      <Sidebar />
      <dialog className="nav-modal" aria-label="Navigation" ref={drawer}>
        <Sidebar close={() => drawer.current.close()} />
      </dialog>
      <div className="workspace">
        <header className="topbar">
          <button
            className="desktop"
            aria-label="Collapse navigation"
            aria-pressed={compact}
            onClick={() => toggle(!compact)}
          >
            <PanelLeft size={19} />
          </button>
          <button
            className="mobile"
            aria-label="Open navigation"
            onClick={() => drawer.current.showModal()}
          >
            <Menu />
          </button>
          <span className="crumb">{group?.[0]}　/</span>
          <b>{group?.slice(1).find(([p]) => '/' + p === pathname)?.[1]}</b>
          <span className="spacer" />
          <span className="date">
            <CalendarDays size={16} />
            {new Date().toLocaleDateString('en-GB', {
              weekday: 'short',
              day: 'numeric',
              month: 'short',
              year: 'numeric',
            })}
          </span>
          {user.role === 'MANAGER' && <AiAssistant key={user.id} />}
          {user.role === 'MANAGER' && <NotificationBell />}
          <button className="profile" popoverTarget="account" aria-label="Account menu">
            <span className="avatar">
              {user.fullName
                .split(' ')
                .map((x) => x[0])
                .join('')
                .slice(0, 2)}
            </span>
            <div className="identity">
              <b>{user.fullName}</b>
              <small>{user.role.toLowerCase()}</small>
            </div>
            <ChevronDown size={15} className="desktop" />
          </button>
          <div id="account" popover="auto" className="card">
            <b>{user.fullName}</b>
            <small>{user.email} · {user.role}</small>
            <label className="checkbox-row">
              <input type="checkbox" checked={dense} onChange={e => setDense(e.target.checked)} />
              Compact tables on this device
            </label>
            <button className="btn btn-secondary" onClick={logout}>
              <LogOut size={16} /> Sign out
            </button>
          </div>
        </header>
        <main className="main-area">
          <Feedback key={pathname}>
            <Outlet />
          </Feedback>
        </main>
      </div>
    </div>
  );
}
