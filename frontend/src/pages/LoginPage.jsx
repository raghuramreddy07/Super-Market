import { Brand } from '../components/AppLayout.jsx';
import { Eye, EyeOff, UserRound, LockKeyhole, Mail } from 'lucide-react';
import { BrandIntro } from '../components/BrandIntro.jsx';
import { apiRequest, apiUrl } from '../api/client.js';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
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

function PasswordField({ name = 'password', label = 'Password', creating = false }) {
  const [shown, setShown] = useState(false);
  const Toggle = shown ? EyeOff : Eye;
  return (
    <div className="auth-field">
      <label htmlFor={name}>{label}</label>
      <div className="auth-input">
        <LockKeyhole aria-hidden="true" />
        <input id={name} name={name} required type={shown ? 'text' : 'password'}
          placeholder={creating ? label : 'Enter your password'}
          minLength={creating ? 15 : 1} maxLength={72}
          autoComplete={creating ? 'new-password' : 'current-password'} />
        <button type="button" aria-label={(shown ? 'Hide ' : 'Show ') + label.toLowerCase()}
          onClick={() => setShown(!shown)}><Toggle aria-hidden="true" /></button>
      </div>
    </div>
  );
}

const titles = { login: 'Sign in', register: 'Create an account', reset: 'Reset password', code: 'Email sign-in' };

export function LoginPage({ mode = 'login' }) {
  const split = mode === 'login';
  const { user } = useAuth();
  const [params] = useSearchParams();
  const authError = params.get('authError');
  return (
    <BrandIntro bypass={mode !== 'login' || Boolean(authError) || Boolean(user)}>
      <main className={split ? 'login-page login-split' : 'login-page'}>
        {split && (
          <section className="welcome">
            <Brand />
            <p>Every item.<br />Every movement.<br /><em>In control.</em></p>
            <Skyline />
          </section>
        )}
        <div className="auth-panel">
          {!split && <div className="auth-logo"><img src="/inventiq.png" alt="Inventiq — Inventory Intelligence" /></div>}
          <AuthForm key={mode} mode={mode} authError={authError} />
        </div>
      </main>
    </BrandIntro>
  );
}

function AuthForm({ mode, authError }) {
  const { user, loading, refreshSession } = useAuth();
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);
  const [sentTo, setSentTo] = useState('');
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState(() => !authError ? '' :
    Object.hasOwn(AUTH_ERROR_MESSAGES, authError) ? AUTH_ERROR_MESSAGES[authError] : AUTH_ERROR_MESSAGES.OAUTH_FAILED);
  const login = mode === 'login';
  const register = mode === 'register';
  const reset = mode === 'reset';
  const creating = register || (reset && sentTo);
  const disabled = loading || pending;

  useEffect(() => {
    if (user) navigate('/', { replace: true });
  }, [user, navigate]);

  async function submit(event) {
    event.preventDefault();
    if (disabled) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    if (creating && fields.password !== fields.confirm) return setError('Passwords do not match.');
    delete fields.confirm;
    setPending(true);
    setError('');
    try {
      if (login || register) {
        const result = await apiRequest('/auth/' + mode, { method: 'POST', body: fields });
        if (result.verificationRequired) return setSentTo(fields.email);
      } else if (!sentTo) {
        await apiRequest('/auth/email', { method: 'POST', body: fields });
        return setSentTo(fields.email);
      } else {
        await apiRequest(reset ? '/auth/reset-password' : '/auth/email/verify', { method: 'POST', body: fields });
        if (reset) return setComplete(true);
      }
      if (!(await refreshSession())) setError('Unable to load your session. Please sign in again.');
    } catch (err) {
      setError(err.status === 429 ? 'Too many attempts. Please wait before trying again.' : err.message);
    } finally {
      setPending(false);
    }
  }

  const action = login ? 'Sign in' : register ? (sentTo ? 'Verify and create account' : 'Create account')
    : !sentTo ? 'Send code' : reset ? 'Update password' : 'Verify and sign in';

  return (
    <div className="auth-view">
      <h1>{complete ? 'Password updated' : titles[mode]}</h1>
      {complete ? <p role="status">Sign in with your new password.</p> :
      <form className="login-card" onSubmit={submit} aria-busy={pending}>
        {reset && !sentTo && <p>Enter your account email to receive a one-time password reset code.</p>}
        {register && <p>Create a staff account. Invited managers should sign in with Google or an email code.</p>}
        <fieldset disabled={disabled}>
          {(login || register) && <label className="auth-field">
            {login ? 'Username or email' : 'Username'}
            <span className="auth-input">
              <UserRound aria-hidden="true" />
              <input name={login ? 'identifier' : 'username'} autoComplete="username" required
                autoCapitalize="none" spellCheck={false} maxLength={login ? 255 : 32}
                placeholder={login ? 'Enter username or email' : 'Choose a username'} />
            </span>
          </label>}
          {!login && <label className="auth-field">Email address
            <span className="auth-input">
              <Mail aria-hidden="true" />
              <input name="email" type="email" autoComplete="email" required maxLength={255}
                readOnly={!!sentTo} placeholder="you@company.com" />
            </span>
          </label>}
          {sentTo && <>
            <p role="status">Check {sentTo} for your one-time code.</p>
            <label className="auth-field">Verification code
              <input name="token" inputMode="numeric" autoComplete="one-time-code"
                required pattern="[0-9]{6,10}" autoFocus />
            </label>
            <button className="auth-link" type="button" onClick={() => { setSentTo(''); setError(''); }}>
              Change email or request another code
            </button>
          </>}
          {(login || creating) && <PasswordField creating={!!creating} label={reset ? 'New password' : 'Password'} />}
          {creating && <>
            <small>Use at least 15 characters, up to 72 bytes.</small>
            <PasswordField name="confirm" label="Confirm password" creating />
          </>}
          {login && <Link className="auth-forgot" to="/forgot-password">Forgot password?</Link>}
          {error && <div className="alert-error" role="alert">{error}</div>}
          <button className="btn btn-primary" type="submit">{pending ? 'Please wait…' : action}</button>
          {(login || register) && <>
            <div className="login-divider">OR</div>
            <button type="button" className="login-google"
              onClick={() => window.location.assign(apiUrl('/auth/google'))}>
          <svg aria-hidden="true" width="22" height="22" viewBox="0 0 18 18">
            <path fill="#4285F4" d="M17.64 9.205c0-.639-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.258h2.908c1.702-1.567 2.684-3.874 2.684-6.614Z"/>
            <path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.181l-2.908-2.258c-.806.54-1.837.859-3.048.859-2.344 0-4.328-1.583-5.036-3.71H.957v2.332A9 9 0 0 0 9 18Z"/>
            <path fill="#FBBC05" d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A9 9 0 0 0 0 9c0 1.452.348 2.827.957 4.042Z"/>
            <path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.346l2.582-2.581C13.463.892 11.426 0 9 0A9 9 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58Z"/>
          </svg>
              {register ? 'Sign up' : 'Sign in'} with Google
            </button>
            {login && <Link className="auth-code" to="/email-code">Sign in with an email code</Link>}
          </>}
        </fieldset>
      </form>}
      <p className="auth-switch">
        {login ? <>New to Inventiq? <Link to="/register">Create an account</Link></>
          : <>{register && 'Already have an account? '}<Link to="/login">Back to sign in</Link></>}
      </p>
    </div>
  );
}
