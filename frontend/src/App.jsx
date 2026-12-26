import { IntelligencePage } from './pages/IntelligencePage';
import { StockPage } from './pages/StockPage';
import { DashboardPage } from './pages/DashboardPage';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppLayout } from './components/AppLayout.jsx';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import { AdjustmentsPage } from './pages/AdjustmentsPage.jsx';
import { DirectoryPage } from './pages/DirectoryPage.jsx';
import { ExpiryPage } from './pages/ExpiryPage.jsx';
import { LoginPage } from './pages/LoginPage.jsx';
import { OutstandingPaymentsPage } from './pages/OutstandingPaymentsPage.jsx';
import { PosPage } from './pages/PosPage.jsx';
import { ProductsPage } from './pages/ProductsPage.jsx';
import { PurchasesPage } from './pages/PurchasesPage.jsx';
import { ReportsPage } from './pages/ReportsPage.jsx';
import { ReturnsPage } from './pages/ReturnsPage.jsx';
import { SalesHistoryPage } from './pages/SalesHistoryPage.jsx';
import { UsersPage } from './pages/UsersPage.jsx';

function ProtectedRoute({ allowedRoles, children }) {
  const { user, loading } = useAuth();
  if (loading) {
    return <div style={{ padding: 32 }}>Loading session...</div>;
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return <Navigate to={user.role === 'MANAGER' ? '/dashboard' : '/pos'} replace />;
  }
  return children;
}

function DefaultRedirect() {
  const { user, loading } = useAuth();
  if (loading) return <div className="session-start" role="status">Loading...</div>;
  if (!user) return <Navigate to="/login" replace />;
  return <Navigate to={user.role === 'MANAGER' ? '/dashboard' : '/pos'} replace />;
}

export function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<LoginPage mode="register" />} />
          <Route path="/forgot-password" element={<LoginPage mode="reset" />} />
          <Route path="/email-code" element={<LoginPage mode="code" />} />
          <Route
            element={
              <ProtectedRoute>
                <AppLayout />
              </ProtectedRoute>
            }
          >
            <Route path="/dashboard" element={<DashboardPage />} />
            <Route path="/intelligence" element={
              <ProtectedRoute allowedRoles={['MANAGER']}><IntelligencePage /></ProtectedRoute>
            } />
            <Route path="/categories" element={<DirectoryPage key="categories" type="categories" />} />
            <Route path="/suppliers" element={<DirectoryPage key="suppliers" type="suppliers" />} />
            <Route path="/customers" element={<DirectoryPage key="customers" type="customers" />} />
            <Route path="/pos" element={<PosPage />} />
            <Route path="/sales" element={<SalesHistoryPage />} />
            <Route path="/returns" element={<ReturnsPage />} />
            <Route path="/products" element={<ProductsPage />} />
            <Route path="/inventory" element={<StockPage key="inventory" />} />
            <Route path="/movements" element={<StockPage key="movements" history />} />
            <Route path="/purchases" element={<PurchasesPage />} />
            <Route path="/expiry" element={<ExpiryPage />} />
            <Route path="/adjustments" element={<AdjustmentsPage />} />
            <Route path="/directory" element={<Navigate to="/customers" replace />} />
            <Route
              path="/payments"
              element={
                <ProtectedRoute allowedRoles={['MANAGER']}>
                  <OutstandingPaymentsPage />
                </ProtectedRoute>
              }
            />
            <Route path="/reports" element={<ReportsPage />} />
            <Route
              path="/users"
              element={
                <ProtectedRoute allowedRoles={['MANAGER']}>
                  <UsersPage />
                </ProtectedRoute>
              }
            />
          </Route>
          <Route path="*" element={<DefaultRedirect />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
