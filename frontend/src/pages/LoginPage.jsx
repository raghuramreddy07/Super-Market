import { apiUrl } from '../api/client.js';
import { Brand } from '../components/AppLayout';
import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

const AUTH_ERROR_MESSAGES = {
  INVITE_NOT_FOUND:
    'No invited staff or manager account matches your Google email. Ask a store manager to add your email first.',
  INVITE_EXPIRED:
    'Your staff invitation has expired. Ask a store manager to renew your invitation and try again.',
  EMAIL_NOT_VERIFIED: 'Your Google account email must be verified before you can sign in.',
  OAUTH_SUBJECT_MISMATCH:
    'This email is already linked to a different Google account. Contact your store manager.',
  ACCOUNT_INACTIVE: 'Your account has been deactivated. Contact your store manager.',
  OAUTH_CANCELLED: 'Google sign-in was cancelled.',
  OAUTH_INVALID_STATE: 'Sign-in session expired or invalid. Please try again.',
  OAUTH_NOT_CONFIGURED:
    'Google OAuth is not configured on the backend yet (set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).',
  OAUTH_FAILED: 'Unable to complete Google sign-in. Please try again.',
};

export function LoginPage() {
  const { user, config } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const authErrorCode = searchParams.get('authError');
  const errorMessage = authErrorCode
    ? AUTH_ERROR_MESSAGES[authErrorCode] || AUTH_ERROR_MESSAGES.OAUTH_FAILED
    : '';

  useEffect(() => {
    if (user) {
      navigate('/', { replace: true });
    }
  }, [user, navigate]);

  return (
    <div className="login-page">
      <div className="card login-card stack">
        <div>
          <Brand />
          <h2>Welcome back</h2>
          <p style={{ margin: '4px 0 0', color: 'var(--text-muted)', fontSize: '0.9rem' }}>
            Sign in to your store workspace.
          </p>
        </div>

        {errorMessage && <div className="alert-error">{errorMessage}</div>}

        {!config.googleOAuthConfigured && !errorMessage && (
          <div className="alert-error">
            Google OAuth credentials are not configured yet on the server.
          </div>
        )}

        <a href={apiUrl('/auth/google')} className="btn btn-primary" style={{ textDecoration: 'none' }}>
          Continue with Google
        </a>

        <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-muted)' }}>
          Sign in with the Google account your manager invited. Open self-registration is disabled.
        </p>
      </div>
    </div>
  );
}
