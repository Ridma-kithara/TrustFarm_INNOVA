import { useState } from "react";
import { api, setToken } from "../api";
import { EyeIcon, EyeOffIcon, LeafIcon, LockIcon, MailIcon, ShieldIcon, SparkIcon } from "../components/Icons";
import ThemeToggle from "../components/ThemeToggle";

export default function Login({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (busy) return;
    if (!email.trim() || !password) {
      setErr("Enter your email and password to continue.");
      return;
    }
    setErr("");
    setBusy(true);
    try {
      const r = await api.login(email.trim(), password);
      setToken(r.token);
      onDone();
    } catch (e: any) {
      setErr(e?.message || "Unable to sign in. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-shell">
      <div className="ambient" aria-hidden="true">
        <span className="orb orb-a" />
        <span className="orb orb-b" />
        <span className="orb orb-c" />
        <span className="grid-noise" />
      </div>

      <div className="login-topbar">
        <div className="brand">
          <div className="brand-mark"><LeafIcon size={22} /></div>
          <div>
            <strong>TrustFarm</strong>
            <span>SmartCrop AI</span>
          </div>
        </div>
        <ThemeToggle />
      </div>

      <div className="login-layout">
        <section className="login-story">
          <span className="eyebrow-pill"><SparkIcon size={15} /> INNOVA 2026 · SmartCrop AI</span>
          <h1>Trusted field intelligence,<br /><span>from sensor to decision.</span></h1>
          <p className="story-lead">
            Sense, verify, predict and explain every irrigation recommendation — so a faulty probe never turns into a wasted harvest.
          </p>

          <div className="story-cards">
            <div className="story-card glass-panel">
              <div className="story-icon"><ShieldIcon size={20} /></div>
              <div>
                <b>Data Trust Engine</b>
                <span>Cross-checks sensors for faults before advice is issued.</span>
              </div>
            </div>
            <div className="story-card glass-panel">
              <div className="story-icon"><SparkIcon size={20} /></div>
              <div>
                <b>3-hour soil forecast</b>
                <span>Learned trend + weather signals explain every irrigation need.</span>
              </div>
            </div>
            <div className="story-card glass-panel">
              <div className="story-icon"><LeafIcon size={20} /></div>
              <div>
                <b>Energy-aware guidance</b>
                <span>Battery state and generation decide what the farm can safely run.</span>
              </div>
            </div>
          </div>

          <div className="tech-strip">
            <span>ESP32 sensors</span><i />
            <span>MQTT</span><i />
            <span>FastAPI</span><i />
            <span>PostgreSQL</span><i />
            <span>scikit-learn</span>
          </div>
        </section>

        <section className="login-panel glass-panel">
          <div className="login-heading">
            <span className="kicker">Welcome back</span>
            <h2>Sign in to your workspace</h2>
            <p>Use your TrustFarm account to view live farm intelligence.</p>
          </div>

          <form
            className="login-form"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <label className="field">
              <span>Email address</span>
              <div className="input-wrap">
                <MailIcon size={18} />
                <input
                  type="email"
                  placeholder="you@farm.local"
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
            </label>

            <label className="field">
              <span>Password</span>
              <div className="input-wrap">
                <LockIcon size={18} />
                <input
                  type={showPw ? "text" : "password"}
                  placeholder="Enter your password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="input-action"
                  onClick={() => setShowPw((v) => !v)}
                  aria-label={showPw ? "Hide password" : "Show password"}
                >
                  {showPw ? <EyeOffIcon size={18} /> : <EyeIcon size={18} />}
                </button>
              </div>
            </label>

            {err && (
              <div className="form-error" role="alert">
                <ShieldIcon size={17} />
                <span>{err}</span>
              </div>
            )}

            <button type="submit" className="primary-btn" disabled={busy}>
              {busy ? <span className="spinner" aria-hidden /> : null}
              {busy ? "Signing in…" : "Sign in to TrustFarm"}
            </button>
          </form>

          <p className="login-note">
            Accounts are created by a farm administrator. Contact your administrator if you need access.
          </p>
        </section>
      </div>
    </div>
  );
}
