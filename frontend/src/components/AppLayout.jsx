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
  CalendarDays,
  Store,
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
    ['dashboard', 'Dashboard', LayoutDashboard],
    ['pos', 'POS checkout', ShoppingCart],
    ['sales', 'Sales history', Receipt],
    ['returns', 'Returns & refunds', RotateCcw],
  ],
  [
    'Inventory',
    ['products', 'Products', Package],
    ['categories', 'Categories', Shapes],
    ['purchases', 'Purchases', ClipboardList],
    ['expiry', 'Expiry management', CalendarClock],
    ['adjustments', 'Adjustments', SlidersHorizontal],
  ],
  ['Directory', ['suppliers', 'Suppliers', Truck], ['customers', 'Customers', Contact]],
  [
    'Management',
    ['payments', 'Outstanding payments', WalletCards],
    ['reports', 'Reports', BarChart3],
    ['users', 'Users & invites', Users],
  ],
];
export function Brand() {
  return (
    <div className="brand">
      <Store size={32} />
      <strong>FreshLedger</strong>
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
export function AppLayout() {
  const { user } = useAuth(),
    { pathname } = useLocation(),
    drawer = useRef(null);
  const [compact, toggle] = useState(false);
  const group = groups.find((g) => g.slice(1).some(([p]) => '/' + p === pathname));
  return (
    <div className={'app-shell ' + (compact ? 'compact' : '')}>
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
