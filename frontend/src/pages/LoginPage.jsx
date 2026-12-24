import { apiRequest, apiUrl } from '../api/client.js';
import { Brand } from '../components/AppLayout';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

const AUTH_ERROR_MESSAGES = {
  EMAIL_MISMATCH: 'The Google account you chose doesn’t match the email you entered. Please try again.',
  INVALID_LOGIN: 'Enter a valid Google email address.',
  INVITE_EXPIRED:
    'Your manager invitation has expired. Ask a store manager to renew your invitation and try again.',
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

let introduced = false;

function Skyline() {
  return (
    <svg className="skyline" viewBox="0 0 800 340" aria-hidden="true">
      <defs>
        <g id="parcel">
          <path d="M0 0 72 -36 144 0 72 36Z M0 0V82L72 118 144 82V0 M72 36V118" />
          <path opacity=".4" d="M36 -18 108 18V100 M0 82 72 46 144 82 M72 -36V46" />
        </g>
      </defs>
      <g stroke="currentColor" fill="none" strokeWidth=".85">
        {Array.from({length: 13}, (_, i) => (
          <path key={i} opacity=".25" d={`M0 ${i*36-180}l800 400 M800 ${i*36-180}l-800 400`} />
        ))}
        {[[40,318],[184,318],[256,282],[400,282],[472,246],[544,210],[616,174],[688,138],
          [472,318],[544,282],[616,246],[688,210],[760,174],[688,282],[760,246],
          [544,200],[616,164],[688,128],[688,46]].map(([x,y]) =>
          <use key={x+'-'+y} href="#parcel" x={x} y={y} />)}
        <path fill="currentColor" opacity=".24" d="M688 46l72 -36 72 36 -72 36Z M544 200l72 -36 72 36 -72 36Z"/>
      </g>
    </svg>
  );
}

export function LoginPage() {
  const { user, refreshSession, loading } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const authErrorCode = searchParams.get('authError');
  const [pending, setPending] = useState('');
  const [error, setError] = useState(() => authErrorCode
    ? Object.hasOwn(AUTH_ERROR_MESSAGES, authErrorCode) ? AUTH_ERROR_MESSAGES[authErrorCode] : AUTH_ERROR_MESSAGES.OAUTH_FAILED
    : '');
  const [email, setEmail] = useState('');
  const [register, setRegister] = useState(false);
  const [intro] = useState(() => !introduced && !authErrorCode);
  useEffect(() => { introduced = true; }, []);
  const disabled = loading || Boolean(pending);

  async function submit(event) {
    event.preventDefault();
    if (disabled) return;
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError('');
    try {
      if (email) {
        await apiRequest('/auth/email/verify', { method: 'POST', body: { email, token: fields.get('token') } });
        if (!(await refreshSession())) setError('Could not load your session. Refresh the page or request another code.');
      } else {
        const address = fields.get('email').trim();
        await apiRequest('/auth/email', { method: 'POST', body: { email: address } });
        setEmail(address);
      }
    } catch (err) {
      setError(err.status === 429 ? 'Too many attempts. Please try again later.' : err.message);
    } finally {
      setPending(false);
    }
  }

  useEffect(() => {
    if (user) {
      navigate('/', { replace: true });
    }
  }, [user, navigate]);

  return (
    <main className={'login-page' + (intro ? ' intro' : '')}>
      <section className="welcome">
        <Brand />
        <h1>Every item.<br />Every movement.<br /><em>In control.</em></h1>
        <Skyline />
      </section>
      <section className="access">
      <form className="login-card stack" onSubmit={submit} aria-busy={Boolean(pending)}>
        <header>
          <h2>{email ? 'Check your email' : register ? 'Join Inventiq' : 'Welcome to Inventiq'}</h2>
          <p>{email ? 'Enter your verification code to continue.' : register
            ? 'Create a staff account. Managers must use their invited email address.'
            : 'Sign in to manage your inventory and operations.'}</p>
        </header>
        {email ? (
          <>
            <p role="status">Enter the code sent to {email}</p>
            <input key="code" name="token" inputMode="numeric" autoComplete="one-time-code"
              pattern="[0-9]{6,10}" required aria-label="Verification code" placeholder="Verification code" autoFocus />
          </>
        ) : (
          <label>Email address
          <input key="email" type="email" name="email" autoComplete="email" placeholder="you@company.com"
            aria-label="Email address" required maxLength={255} readOnly={disabled} /></label>
        )}
        {error && <div className="alert-error" role="alert">{error}</div>}
        <button className="btn btn-primary" disabled={disabled}>
          {pending ? 'Please wait…' : email ? 'Verify code' : 'Continue'}
        </button>
        {email && <button className="btn" type="button" disabled={disabled}
          onClick={() => { setEmail(''); setError(''); }}>Back to email</button>}
        <div className="login-divider">OR</div>
        <button type="button" className="login-google" title="Continue with Google"
          aria-label="Continue with Google" disabled={disabled}
          onClick={() => window.location.assign(apiUrl('/auth/google'))}>
          <svg aria-hidden="true" width="22" height="22" viewBox="0 0 18 18">
            <path fill="#4285F4" d="M17.64 9.205c0-.639-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.258h2.908c1.702-1.567 2.684-3.874 2.684-6.614Z"/>
            <path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.181l-2.908-2.258c-.806.54-1.837.859-3.048.859-2.344 0-4.328-1.583-5.036-3.71H.957v2.332A9 9 0 0 0 9 18Z"/>
            <path fill="#FBBC05" d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A9 9 0 0 0 0 9c0 1.452.348 2.827.957 4.042Z"/>
            <path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.346l2.582-2.581C13.463.892 11.426 0 9 0A9 9 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58Z"/>
          </svg>
        </button>
        {!email && <p className="switch-mode">
          {register ? 'Already have an account?' : 'New to Inventiq?'}{' '}
          <button type="button" className="link" disabled={disabled}
            onClick={() => { setRegister(!register); setError(''); }}>
            {register ? 'Sign in' : 'Create account'}
          </button>
        </p>}
      </form>
      </section>
    </main>
  );
}
