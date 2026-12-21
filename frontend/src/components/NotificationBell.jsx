import { Bell, CheckCheck, AlertTriangle, Clock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiRequest } from '../api/client.js';

export function NotificationBell() {
  const navigate = useNavigate();
  const containerRef = useRef(null);

  const [open, setOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function fetchUnreadCount() {
    try {
      const data = await apiRequest('/notifications/unread-count');
      setUnreadCount(data.unreadCount || 0);
    } catch {
      // Non-blocking polling failure
    }
  }

  async function fetchNotifications() {
    setLoading(true);
    setError('');
    try {
      const data = await apiRequest('/notifications?limit=25');
      setNotifications(data.notifications || []);
      setUnreadCount(data.unreadCount || 0);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchUnreadCount();
    const timer = setInterval(fetchUnreadCount, 60000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!open) return;
    function handleOutsideClick(e) {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
      }
    }
    function handleEsc(e) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  function toggleOpen() {
    const next = !open;
    setOpen(next);
    if (next) {
      fetchNotifications();
    }
  }

  async function markOneRead(notification) {
    if (!notification.isRead) {
      try {
        const data = await apiRequest(`/notifications/${notification.id}/read`, {
          method: 'PATCH',
        });
        setUnreadCount(data.unreadCount ?? 0);
        setNotifications((prev) =>
          prev.map((n) => (n.id === notification.id ? { ...n, isRead: true } : n)),
        );
      } catch {
        // Proceed with navigation even if read toggle fails temporarily
      }
    }
    setOpen(false);
    if (notification.linkPath) {
      navigate(notification.linkPath);
    } else if (notification.purchaseItemId) {
      navigate(`/expiry?highlight=${notification.purchaseItemId}`);
    } else {
      navigate('/expiry');
    }
  }

  async function markAllRead() {
    setError('');
    try {
      await apiRequest('/notifications/mark-all-read', { method: 'POST' });
      setUnreadCount(0);
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="notif-wrap" ref={containerRef}>
      <button
        type="button"
        className="notif-bell"
        aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
        aria-expanded={open}
        onClick={toggleOpen}
      >
        <Bell size={19} />
        {unreadCount > 0 && (
          <span className="notif-badge">{unreadCount > 99 ? '99+' : unreadCount}</span>
        )}
      </button>

      {open && (
        <div className="notif-panel" role="dialog" aria-label="Expiry notifications">
          <div className="spread notif-header">
            <strong>Notifications</strong>
            {unreadCount > 0 && (
              <button type="button" className="link notif-mark-all" onClick={markAllRead}>
                <CheckCheck size={15} />
                Mark all read
              </button>
            )}
          </div>

          {error && (
            <div className="alert-error" style={{ margin: 12 }}>
              {error}
            </div>
          )}

          {loading ? (
            <div className="notif-empty">Loading notifications…</div>
          ) : notifications.length === 0 ? (
            <div className="notif-empty">No expiry notifications yet.</div>
          ) : (
            <div className="notif-list">
              {notifications.map((n) => {
                const isExpired = n.title.toLowerCase().startsWith('expired');
                return (
                  <button
                    key={n.id}
                    type="button"
                    className={`notif-item ${n.isRead ? 'read' : 'unread'}`}
                    onClick={() => markOneRead(n)}
                  >
                    <span className={`notif-icon ${isExpired ? 'danger' : 'warning'}`}>
                      {isExpired ? <AlertTriangle size={16} /> : <Clock size={16} />}
                    </span>
                    <span className="notif-body">
                      <b>{n.title}</b>
                      <small>{n.message}</small>
                      <small className="notif-time">
                        {new Date(n.createdAt).toLocaleString()}
                      </small>
                    </span>
                    {!n.isRead && <span className="notif-dot" aria-label="Unread" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
