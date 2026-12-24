import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { motion } from "framer-motion";
import {
  AlertTriangle, ArrowLeft, ArrowRight, CheckCircle2, Eye, EyeOff, KeyRound, Leaf, Lock,
  Mail, ShieldAlert, ShieldCheck, Sparkles,
} from "lucide-react";
import { api, authApi } from "../lib/api";
import { useAuth } from "../lib/auth";
import { usePrefersReducedMotion } from "../lib/hooks";
import FarmTwin from "../components/FarmTwin";
import { Badge, Button, Field, InlineAlert, Input } from "../components/ui";
import AppearanceControls from "../components/AppearanceControls";
import { useI18n } from "../lib/i18n";

function AuthBrandPanel() {
  const reduced = usePrefersReducedMotion();
  return (
    <aside className="auth-aside">
      <Link to="/" className="brand auth-brand" aria-label="TrustFarm home">
        <span className="brand-mark"><Leaf size={20} strokeWidth={2.2} /></span>
        <span className="brand-text"><strong>TrustFarm</strong><small>INNOVA</small></span>
      </Link>
      <div className="auth-aside-copy">
        <p className="eyebrow">Trust-gated agriculture intelligence</p>
        <h2>Know what your fields can be trusted to tell you.</h2>
        <p>Validated telemetry, explainable trust and advisory-only guidance for every role in your farm operation.</p>
      </div>
      <motion.div
        className="auth-twin"
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: reduced ? 0 : 0.6 }}
      >
        <FarmTwin illustrative interactive caption="Illustrative field diorama" />
      </motion.div>
      <ul className="auth-points">
        <li><ShieldCheck size={16} aria-hidden="true" /> Tenant isolation enforced by database policies</li>
        <li><Sparkles size={16} aria-hidden="true" /> AGRO — advisory-only, grounded in your farm</li>
        <li><Lock size={16} aria-hidden="true" /> No automatic pump or valve control</li>
      </ul>
    </aside>
  );
}

export function LoginPage() {
  useEffect(() => { document.title = "Sign in · TrustFarm INNOVA"; }, []);
  const { t } = useI18n();
  const { me, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const reduced = usePrefersReducedMotion();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mfaCode, setMfaCode] = useState("");
  const [needMfa, setNeedMfa] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const from = ((location.state as { from?: string } | null)?.from) || "/app";

  useEffect(() => {
    if (me) navigate(from, { replace: true });
  }, [me, navigate, from]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (!email.trim() || !password) {
      setError("Enter your email and password.");
      return;
    }
    if (needMfa && !mfaCode.trim()) {
      setError("Enter the 6-digit code from your authenticator app or a recovery code.");
      return;
    }
    setBusy(true);
    try {
      await login(email.trim(), password, needMfa ? mfaCode.trim() : undefined);
      navigate(from, { replace: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Sign-in failed";
      if (/MFA/i.test(message)) {
        setNeedMfa(true);
        setError(needMfa ? "That verification code was not accepted. Check your authenticator app and try again." : "Two-factor authentication is enabled for this account. Enter your 6-digit code or a recovery code.");
      } else {
        setError(message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell">
      <AuthBrandPanel />
      <main className="auth-main">
        <div className="auth-appearance"><AppearanceControls /></div>
        <motion.div
          className="auth-card"
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: reduced ? 0 : 0.35, ease: [0.2, 0.8, 0.2, 1] }}
        >
          <div className="auth-head">
            <Badge tone="green" icon={<Lock size={12} />}>Secure workspace</Badge>
            <h1>{t("auth.welcomeBack")}</h1>
            <p>{t("landing.subtitle")}</p>
          </div>

          {error && (
            <InlineAlert tone="danger" title={needMfa ? "Verification needed" : "Could not sign in"}>
              {error}
            </InlineAlert>
          )}

          <form className="auth-form" onSubmit={submit} noValidate>
            <Field label={t("auth.email")} htmlFor="login-email" required>
              <div className="input-icon-wrap">
                <Mail size={16} aria-hidden="true" />
                <Input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@organisation.com"
                  invalid={Boolean(error) && !email}
                  disabled={busy}
                  autoFocus
                />
              </div>
            </Field>
            <Field label={t("auth.password")} htmlFor="login-password" required>
              <div className="input-icon-wrap input-icon-after">
                <Lock size={16} aria-hidden="true" />
                <Input
                  id="login-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Your password"
                  invalid={Boolean(error) && !password}
                  disabled={busy}
                />
                <button
                  type="button"
                  className="input-reveal"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </Field>

            {needMfa && (
              <Field label="Verification code" htmlFor="login-mfa" hint="6-digit code from your authenticator app, or a single-use recovery code." required>
                <div className="input-icon-wrap">
                  <KeyRound size={16} aria-hidden="true" />
                  <Input
                    id="login-mfa"
                    inputMode="text"
                    autoComplete="one-time-code"
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                    placeholder="123456"
                    disabled={busy}
                    autoFocus
                  />
                </div>
              </Field>
            )}

            <Button type="submit" variant="primary" size="lg" block loading={busy}>
              {needMfa ? "Verify and sign in" : "Sign in"} <ArrowRight size={16} />
            </Button>
          </form>

          <div className="auth-links">
            <Link to="/reset-password">Forgot your password?</Link>
            <span className="muted">Have an invitation link? Open it to create your account.</span>
          </div>

          <div className="auth-foot-note">
            <ShieldCheck size={15} aria-hidden="true" />
            <span>Five failed attempts temporarily lock an account. Sessions can be revoked from Settings.</span>
          </div>
        </motion.div>
        <p className="auth-copyright">TrustFarm INNOVA · Advisory-only field intelligence</p>
      </main>
    </div>
  );
}

export function AcceptInvitationPage() {
  useEffect(() => { document.title = "Accept invitation · TrustFarm INNOVA"; }, []);
  const [params] = useSearchParams();
  const [token, setToken] = useState(params.get("token") || "");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ email: string; orgName?: string; role?: string; orgId?: number } | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (!token.trim()) { setError("An invitation token is required. Paste the full link or token from your administrator."); return; }
    if (password.length < 10) { setError("Choose a password of at least 10 characters."); return; }
    if (password !== confirm) { setError("The passwords do not match."); return; }
    setBusy(true);
    try {
      const res = await api.acceptInvitation({ token: token.trim(), password, ...(name.trim() ? { name: name.trim() } : {}) });
      setResult({ email: String(res.email || "your account"), orgName: res.org?.name, orgId: res.org?.id ?? res.org_id, role: res.role });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not accept the invitation");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell auth-shell-simple">
      <main className="auth-main auth-main-single">
        <div className="auth-appearance"><AppearanceControls /></div>
        <motion.div className="auth-card" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
          <Link to="/login" className="back-link"><ArrowLeft size={15} /> Back to sign in</Link>
          {result ? (
            <div className="auth-result">
              <span className="result-icon"><CheckCircle2 size={26} aria-hidden="true" /></span>
              <h1>You're in the workspace</h1>
              <p>
                The invitation for <strong>{result.email}</strong> was accepted{result.role ? ` as ${result.role.replace(/_/g, " ")}` : ""}.
                Sign in with your new password to continue.
              </p>
              <Link to="/login" className="btn btn-primary btn-lg btn-block">Go to sign in <ArrowRight size={16} /></Link>
              <p className="muted small">If you were invited to a customer workspace, it will be your default after sign-in.</p>
            </div>
          ) : (
            <>
              <div className="auth-head">
                <Badge tone="green" icon={<Mail size={12} />}>Invitation</Badge>
                <h1>Create your account</h1>
                <p>Invitations are single-use and time-limited. Your role and farm access were set by the organisation administrator.</p>
              </div>
              {error && <InlineAlert tone="danger" title="Could not accept invitation">{error}</InlineAlert>}
              <form className="auth-form" onSubmit={submit} noValidate>
                {!params.get("token") && (
                  <Field label="Invitation token or link" htmlFor="inv-token" required hint="Paste the token or the full invitation link you received.">
                    <Input
                      id="inv-token"
                      value={token}
                      onChange={(e) => {
                        const v = e.target.value.trim();
                        const match = v.match(/[?&]token=([^&\s]+)/);
                        setToken(match ? decodeURIComponent(match[1]) : v);
                      }}
                      placeholder="Paste invitation link or token"
                      autoComplete="off"
                    />
                  </Field>
                )}
                <Field label="Your name" htmlFor="inv-name" hint="Shown to teammates in tasks and chat.">
                  <Input id="inv-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Nimal Perera" autoComplete="name" />
                </Field>
                <Field label="Create password" htmlFor="inv-password" required hint="At least 10 characters.">
                  <div className="input-icon-wrap input-icon-after">
                    <Lock size={16} aria-hidden="true" />
                    <Input
                      id="inv-password"
                      type={showPassword ? "text" : "password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="new-password"
                      placeholder="Choose a strong password"
                      invalid={Boolean(error) && password.length < 10}
                    />
                    <button type="button" className="input-reveal" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? "Hide password" : "Show password"}>
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </Field>
                <Field label="Confirm password" htmlFor="inv-confirm" required error={confirm && confirm !== password ? "Passwords do not match." : null}>
                  <Input id="inv-confirm" type={showPassword ? "text" : "password"} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" placeholder="Repeat your password" />
                </Field>
                <Button type="submit" variant="primary" size="lg" block loading={busy}>Accept invitation <ArrowRight size={16} /></Button>
              </form>
              <div className="auth-foot-note">
                <ShieldAlert size={15} aria-hidden="true" />
                <span>If you already have an account with this email, the existing account is linked to the new membership — your existing password stays unchanged.</span>
              </div>
            </>
          )}
        </motion.div>
      </main>
    </div>
  );
}

export function ResetPasswordPage() {
  useEffect(() => { document.title = "Reset password · TrustFarm INNOVA"; }, []);
  const [params] = useSearchParams();
  const [token, setToken] = useState(params.get("token") || "");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requested, setRequested] = useState(false);
  const [manualConfirm, setManualConfirm] = useState(false);
  const [done, setDone] = useState(false);
  const confirmMode = Boolean(params.get("token")) || manualConfirm;

  const requestReset = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (!email.trim()) { setError("Enter your account email."); return; }
    setBusy(true);
    try {
      await api.passwordResetRequest(email.trim());
      setRequested(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not request a password reset");
    } finally {
      setBusy(false);
    }
  };

  const confirmReset = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (!token.trim()) { setError("A reset token is required."); return; }
    if (password.length < 10) { setError("Choose a password of at least 10 characters."); return; }
    if (password !== confirm) { setError("The passwords do not match."); return; }
    setBusy(true);
    try {
      await api.passwordResetConfirm(token.trim(), password);
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reset the password");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell auth-shell-simple">
      <main className="auth-main auth-main-single">
        <div className="auth-appearance"><AppearanceControls /></div>
        <motion.div className="auth-card" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
          <Link to="/login" className="back-link"><ArrowLeft size={15} /> Back to sign in</Link>
          {done ? (
            <div className="auth-result">
              <span className="result-icon"><CheckCircle2 size={26} aria-hidden="true" /></span>
              <h1>Password updated</h1>
              <p>Your password was changed and all existing sessions were revoked. Sign in with your new password.</p>
              <Link to="/login" className="btn btn-primary btn-lg btn-block">Go to sign in <ArrowRight size={16} /></Link>
            </div>
          ) : (confirmMode || token) ? (
            <>
              <div className="auth-head">
                <Badge tone="amber" icon={<KeyRound size={12} />}>Password reset</Badge>
                <h1>Choose a new password</h1>
                <p>Resetting your password revokes active sessions for your account.</p>
              </div>
              {error && <InlineAlert tone="danger" title="Could not reset password">{error}</InlineAlert>}
              <form className="auth-form" onSubmit={confirmReset} noValidate>
                {!params.get("token") && (
                  <Field label="Reset token" htmlFor="reset-token" required>
                    <Input id="reset-token" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" placeholder="Paste reset token" />
                  </Field>
                )}
                <Field label="New password" htmlFor="reset-password" required hint="At least 10 characters.">
                  <Input id="reset-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" placeholder="New password" />
                </Field>
                <Field label="Confirm new password" htmlFor="reset-confirm" required error={confirm && confirm !== password ? "Passwords do not match." : null}>
                  <Input id="reset-confirm" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" placeholder="Repeat new password" />
                </Field>
                <Button type="submit" variant="primary" size="lg" block loading={busy}>Update password</Button>
              </form>
            </>
          ) : (
            <>
              <div className="auth-head">
                <Badge tone="amber" icon={<KeyRound size={12} />}>Account recovery</Badge>
                <h1>Forgot your password?</h1>
                <p>Enter your account email to request a reset. For privacy, we show the same response whether or not an account exists.</p>
              </div>
              {error && <InlineAlert tone="danger" title="Could not request reset">{error}</InlineAlert>}
              {requested ? (
                <InlineAlert tone="info" title="Check your reset channel">
                  If an account exists for <strong>{email}</strong>, a single-use reset token has been created. In this deployment email delivery may not be configured — ask your organisation owner or platform administrator for the token, then enter it below.
                </InlineAlert>
              ) : null}
              {!requested ? (
                <form className="auth-form" onSubmit={requestReset} noValidate>
                  <Field label="Email address" htmlFor="reset-email" required>
                    <div className="input-icon-wrap">
                      <Mail size={16} aria-hidden="true" />
                      <Input id="reset-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" placeholder="you@organisation.com" />
                    </div>
                  </Field>
                  <Button type="submit" variant="primary" size="lg" block loading={busy}>Request password reset</Button>
                </form>
              ) : (
                <div className="auth-stack">
                  <Button variant="secondary" block onClick={() => setRequested(false)}>Request another email</Button>
                  <Button variant="ghost" block onClick={() => setManualConfirm(true)}>I already have a reset token</Button>
                </div>
              )}
            </>
          )}
        </motion.div>
      </main>
    </div>
  );
}
