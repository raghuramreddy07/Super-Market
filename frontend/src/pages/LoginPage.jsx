import { apiRequest } from '../api/client.js';
import { Brand } from '../components/AppLayout';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

const AUTH_ERROR_MESSAGES = {
  INVITE_NOT_FOUND: 'No account found for this email. Choose Sign up with Google to join as staff.',
  EMAIL_MISMATCH: 'The Google account you chose doesn’t match the email you entered. Please try again.',
  INVALID_LOGIN: 'Enter a valid Google email address.',
  INVITE_EXPIRED:
    'Your staff invitation has expired. Ask a store manager to renew your invitation and try again.',
  EMAIL_NOT_VERIFIED: 'Your Google account email must be verified before you can sign in.',
  OAUTH_SUBJECT_MISMATCH:
    'This email is already linked to a different Google account. Contact your store manager.',
  ACCOUNT_INACTIVE: 'Your account has been deactivated. Contact your store manager.',
  OAUTH_CANCELLED: 'Google sign-in was cancelled.',
  OAUTH_INVALID_STATE: 'Sign-in session expired or invalid. Please try again.',
  OAUTH_NOT_CONFIGURED:
    'Google access is unavailable. Contact your store manager.',
  OAUTH_FAILED: 'Unable to complete Google sign-in. Please try again.',
};

export function LoginPage() {
  const { user, config, loading } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const authErrorCode = searchParams.get('authError');
  const [pending, setPending] = useState('');
  const [error, setError] = useState(() => authErrorCode
    ? Object.hasOwn(AUTH_ERROR_MESSAGES, authErrorCode) ? AUTH_ERROR_MESSAGES[authErrorCode] : AUTH_ERROR_MESSAGES.OAUTH_FAILED
    : '');
  const disabled = loading || Boolean(pending) || !config.googleOAuthConfigured;

  useEffect(() => {
    const reset = () => setPending('');
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, []);

  async function startGoogle(event) {
    event.preventDefault();
    if (disabled) return;
    const intent = event.nativeEvent.submitter?.value || 'signin';
    const email = event.currentTarget.elements.email.value.trim();
    setPending(intent);
    setError('');
    try {
      const { url } = await apiRequest('/auth/google', { method: 'POST', body: { email, intent } });
      window.location.assign(url);
    } catch (err) {
      setPending('');
      setError(err.status === 429 ? 'Too many attempts. Try again in 15 minutes.'
        : AUTH_ERROR_MESSAGES[err.code] || 'Unable to reach Google sign-in. Check your connection and try again.');
    }
  }

  useEffect(() => {
    if (user) {
      navigate('/', { replace: true });
    }
  }, [user, navigate]);

  return (
    <div className="login-page">
      <form className="card login-card stack" onSubmit={startGoogle} aria-busy={Boolean(pending)}>
        <div>
          <Brand />
          <h2>Welcome to your store</h2>
          <p>Use your Google account to continue.</p>
        </div>

        <label>
          Google email address
          <input type="email" name="email" autoComplete="email" placeholder="you@example.com"
            required maxLength={255} readOnly={Boolean(pending)} onChange={() => setError('')} />
        </label>

        {(error || !config.googleOAuthConfigured) && (
          <div className="alert-error" role="alert">{error || AUTH_ERROR_MESSAGES.OAUTH_NOT_CONFIGURED}</div>
        )}

        <button type="submit" value="signin" className="btn btn-primary" disabled={disabled}>
          {pending === 'signin' ? 'Opening Google…' : 'Sign in with Google'}
        </button>
        <div className="login-signup">
          <p>New here? Create a staff account.</p>
          <button type="submit" value="signup" className="btn btn-secondary" disabled={disabled}>
            {pending === 'signup' ? 'Opening Google…' : 'Sign up with Google'}
          </button>
        </div>
      </form>
    </div>
  );
}
