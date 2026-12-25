import {
  BarChart3,
  ChartNoAxesCombined,
  Bell,
  LockKeyhole,
  Sparkles,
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
import { Dialog, Feedback } from './UI';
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
    ['intelligence', 'Inventory intelligence', ChartNoAxesCombined],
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
              ['users', 'payments', 'intelligence'].includes(path) && user.role !== 'MANAGER' ? null : (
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

function LockedAction({ label, icon: Icon, className, children }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <div className={className}>
        <button
          type="button"
          className="notif-bell"
          aria-label={label + ' — Manager access required'}
          aria-haspopup="dialog"
          title={label + ' — Manager access required'}
          onClick={() => setOpen(true)}
        >
          <Icon size={19} />
          <span className="action-lock"><LockKeyhole size={11} strokeWidth={2.5} /></span>
        </button>
      </div>
      {open && (
        <Dialog title="Manager Access Required" close={close}>
          <div className="access-notice">
            <span><LockKeyhole size={24} /></span>
            <p>{children}</p>
            <button type="button" className="btn btn-primary" onClick={close}>Close</button>
          </div>
        </Dialog>
      )}
    </>
  );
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
          {user.role === 'MANAGER' ? (
            <>
              <AiAssistant key={user.id} />
              <NotificationBell />
            </>
          ) : (
            <>
              <LockedAction label="AI Assistant" icon={Sparkles} className="ai-assistant">
                The AI Assistant is available exclusively to users with Manager access.
              </LockedAction>
              <LockedAction label="Notifications" icon={Bell} className="notif-wrap">
                Notifications are available exclusively to users with Manager access.
              </LockedAction>
            </>
          )}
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
