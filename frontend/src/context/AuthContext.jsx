import { createContext, useContext, useEffect, useState } from 'react';
import { apiRequest } from '../api/client.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [config, setConfig] = useState({
    currencyCode: 'USD',
    currencySymbol: '$',
    googleOAuthConfigured: true,
  });
  const [loading, setLoading] = useState(true);

  async function refreshSession() {
    try {
      const data = await apiRequest('/auth/me');
      setUser(data.user);
      if (data.config) setConfig(data.config);
      return true;
    } catch {
      setUser(null);
      try {
        const status = await apiRequest('/auth/status');
        setConfig((prev) => ({
          ...prev,
          googleOAuthConfigured: Boolean(status.googleOAuthConfigured),
        }));
      } catch {
        // Ignore status check error when offline
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refreshSession();
  }, []);

  async function logout() {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } finally {
      setUser(null);
    }
  }

  function formatCurrency(amount) {
    const num = Number(amount ?? 0);
    return `${config.currencySymbol}${num.toFixed(2)}`;
  }

  return (
    <AuthContext.Provider
      value={{ user, config, loading, logout, refreshSession, formatCurrency }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
