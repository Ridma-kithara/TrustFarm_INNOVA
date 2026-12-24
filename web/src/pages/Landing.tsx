import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import {
  Activity, AlertTriangle, ArrowRight, Bell, Building2, CheckCircle2, ClipboardList, Cpu, Eye,
  FileBarChart2, Handshake, History, Leaf, Lock, Map, MessageSquare, Radio, ShieldAlert,
  ShieldCheck, Sparkles, Sprout,
} from "lucide-react";
import { useAuth } from "../lib/auth";
import { usePrefersReducedMotion } from "../lib/hooks";
import { useI18n } from "../lib/i18n";
import AppearanceControls from "../components/AppearanceControls";
import FarmTwin from "../components/FarmTwin";
import { Badge } from "../components/ui";

const fadeUp = (reduced: boolean, delay = 0) => ({
  initial: reduced ? { opacity: 0 } : { opacity: 0, y: 22 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, margin: "-80px" },
  transition: { duration: reduced ? 0 : 0.55, delay: reduced ? 0 : delay, ease: [0.2, 0.8, 0.2, 1] as const },
});

const MODULES = [
  { icon: Map, title: "Unified field workspace", body: "One role-aware workspace with farm, zone and sensor context — from owner oversight to a field employee's daily checks." },
  { icon: Radio, title: "Trust-gated telemetry", body: "Every reading is validated, plausibility-checked and scored before advice is shown. Anomalies pause recommendations instead of guessing." },
  { icon: Cpu, title: "Provisioned IoT fleet", body: "Per-device MQTT credentials, client-ID pinning, topic ACLs, provisioning tokens and one-click rotation or revocation." },
  { icon: Bell, title: "Alerts, tasks & chat", body: "Acknowledge or resolve alerts, assign work with an audit trail, coordinate in farm-scoped conversations and keep notifications in one inbox." },
  { icon: Sprout, title: "Agronomy records", body: "Crop cycles, harvests, resource applications, equipment and zone profiles sit alongside live sensor trust." },
  { icon: FileBarChart2, title: "Reports & evidence", body: "Operational overviews and audited exports of telemetry, alerts, tasks, members and audit excerpts — org-scoped and expiring." },
  { icon: Building2, title: "Tenant lifecycle", body: "Platform onboarding, plans and entitlements, suspension with grace periods, reversible closure and explicit owner gates." },
  { icon: Handshake, title: "Time-bound service grants", body: "Platform staff access customer data only through audited, expiring grants scoped to a farm and purpose." },
];

const PERSONAS = [
  { icon: Leaf, role: "Owners & administrators", text: "Organisation health, people and farm scoping, device lifecycle, reports, exports and closure." },
  { icon: Activity, role: "Farm managers", text: "Zone trust, recommendations, irrigation decisions with context, tasks, work orders, crops and assistant." },
  { icon: ClipboardList, role: "Field employees", text: "Assigned zoning, alerts to acknowledge, tasks to complete, team chat and a limited assistant view." },
  { icon: ShieldCheck, role: "Platform team", text: "Customer onboarding, fleet metadata, device inventory, dead-letter triage, support desk and governance." },
];

export default function Landing() {
  const { me } = useAuth();
  const navigate = useNavigate();
  const reduced = usePrefersReducedMotion();
  const { t, lang } = useI18n();
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    document.title = "TrustFarm INNOVA — Trust-gated farm intelligence";
  }, []);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <div className="landing">
      <a className="skip-link" href="#landing-main">{t("shell.skip")}</a>
      <header className={`landing-nav${scrolled ? " is-scrolled" : ""}`}>
        <Link to="/" className="brand" aria-label="TrustFarm home">
          <span className="brand-mark"><Leaf size={20} strokeWidth={2.2} /></span>
          <span className="brand-text"><strong>TrustFarm</strong><small>INNOVA</small></span>
        </Link>
        <nav className="landing-links" aria-label="Landing sections">
          <a href="#platform">Platform</a>
          <a href="#trust">Trust gating</a>
          <a href="#assistant">AGRO</a>
          <a href="#security">Security</a>
        </nav>
        <div className="landing-actions">
          <AppearanceControls />
          {me ? (
            <button type="button" className="btn btn-primary btn-md" onClick={() => navigate("/app")}>
              Open workspace <ArrowRight size={15} />
            </button>
          ) : (
            <Link to="/login" className="btn btn-primary btn-md">Sign in <ArrowRight size={15} /></Link>
          )}
        </div>
      </header>

      <main id="landing-main">
        <section className="hero">
          <div className="hero-glow" aria-hidden="true" />
          <div className="hero-copy">
            <motion.p className="eyebrow-pill" {...fadeUp(reduced)}>
              <span className="pulse-dot" aria-hidden="true" /> {t("landing.eyebrow")}
            </motion.p>
            <motion.h1 {...fadeUp(reduced, 0.05)}>
              {lang === "en" ? <>Field data you can act on — <em>only when it can be trusted.</em></> : t("landing.title")}
            </motion.h1>
            <motion.p className="hero-sub" {...fadeUp(reduced, 0.1)}>
              {lang === "en"
                ? "TrustFarm INNOVA validates every sensor reading before advice reaches your team. When readings disagree, drift or go stale, the platform says so — and pauses the recommendation."
                : t("landing.subtitle")}
            </motion.p>
            <motion.div className="hero-cta" {...fadeUp(reduced, 0.15)}>
              <Link to={me ? "/app" : "/login"} className="btn btn-primary btn-lg">
                {me ? t("landing.cta") : t("auth.signIn")} <ArrowRight size={17} />
              </Link>
              <a href="#trust" className="btn btn-secondary btn-lg">See how trust gating works</a>
            </motion.div>
            <motion.ul className="hero-promises" {...fadeUp(reduced, 0.2)}>
              <li><CheckCircle2 size={15} aria-hidden="true" /> Advisory-only by design — no automatic pumps or valves</li>
              <li><CheckCircle2 size={15} aria-hidden="true" /> Multi-tenant isolation enforced in the database and API</li>
              <li><CheckCircle2 size={15} aria-hidden="true" /> Built for owners, field teams and platform operators</li>
            </motion.ul>
          </div>

          <motion.div
            className="hero-visual"
            initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 18 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ duration: reduced ? 0 : 0.7, delay: reduced ? 0 : 0.15, ease: [0.2, 0.8, 0.2, 1] }}
          >
            <FarmTwin
              illustrative
              interactive
              className="hero-twin"
              overlay={(
                <div className="hero-twin-overlay">
                  <Badge tone="green" icon={<ShieldCheck size={13} />}>Advisory-only</Badge>
                  <span className="hero-twin-note">No automatic actuation</span>
                </div>
              )}
              caption="Illustrative field diorama. In your workspace, tower colours reflect validated live zone trust."
            />
            <div className="floating-card floating-card-top" aria-hidden="true">
              <span className="fc-icon green"><ShieldCheck size={16} /></span>
              <div><strong>Green trust</strong><small>Sensors agree, reading is fresh</small></div>
            </div>
            <div className="floating-card floating-card-bottom" aria-hidden="true">
              <span className="fc-icon amber"><AlertTriangle size={16} /></span>
              <div><strong>Amber review</strong><small>Advice paused until verified</small></div>
            </div>
          </motion.div>
        </section>

        <section id="trust" className="landing-section trust-section">
          <div className="landing-inner">
            <motion.div className="section-intro" {...fadeUp(reduced)}>
              <p className="eyebrow">The trust ladder</p>
              <h2>Three outcomes. One honest answer.</h2>
              <p>Trust is computed server-side from freshness, plausibility, sensor agreement, replay protection and device clock integrity. Colour is never the only signal — every result carries an icon, label and numeric score.</p>
            </motion.div>
            <div className="trust-ladder">
              {[
                { tone: "green", icon: CheckCircle2, title: "Green trust", score: "High score", body: "Readings are fresh and consistent. Irrigation advice can be considered after a visual check of the field.", action: "Advice shown" },
                { tone: "amber", icon: AlertTriangle, title: "Amber trust", score: "Anomaly flagged", body: "Something looks off — clock skew, a sensor outlier or a borderline reading. Inspect the field or device; advice is paused.", action: "Advice held" },
                { tone: "red", icon: ShieldAlert, title: "Red trust", score: "Gate blocked", body: "Readings are stale, implausible or contradictory. Do not irrigate based on this data until the fault is verified.", action: "Advice blocked" },
              ].map((item, i) => {
                const Icon = item.icon;
                return (
                  <motion.article key={item.tone} className={`trust-card trust-card-${item.tone}`} {...fadeUp(reduced, i * 0.08)}>
                    <div className="trust-card-head">
                      <span className="trust-card-icon"><Icon size={22} aria-hidden="true" /></span>
                      <Badge tone={item.tone as "green" | "amber" | "red"}>{item.score}</Badge>
                    </div>
                    <h3>{item.title}</h3>
                    <p>{item.body}</p>
                    <span className="trust-card-outcome">{item.action}</span>
                  </motion.article>
                );
              })}
            </div>
            <motion.div className="trust-evidence" {...fadeUp(reduced, 0.1)}>
              <div><Eye size={18} aria-hidden="true" /><span><strong>Explainable flags</strong> Every downgrade lists human-readable reasons.</span></div>
              <div><History size={18} aria-hidden="true" /><span><strong>Trust history</strong> Score, level and flags are stored for review.</span></div>
              <div><Lock size={18} aria-hidden="true" /><span><strong>Server time is authoritative</strong> Device timestamps are never trusted blindly.</span></div>
            </motion.div>
          </div>
        </section>

        <section id="platform" className="landing-section">
          <div className="landing-inner">
            <motion.div className="section-intro" {...fadeUp(reduced)}>
              <p className="eyebrow">One workspace, every role</p>
              <h2>Everything a farm operation needs, without five disconnected dashboards.</h2>
              <p>Sign in once. Switch organisation context when you belong to more than one. Navigation, actions and data are scoped by server-enforced role and farm assignment.</p>
            </motion.div>
            <div className="module-grid">
              {MODULES.map((m, i) => {
                const Icon = m.icon;
                return (
                  <motion.article key={m.title} className="module-card" {...fadeUp(reduced, (i % 4) * 0.06)}>
                    <span className="module-icon"><Icon size={20} aria-hidden="true" /></span>
                    <h3>{m.title}</h3>
                    <p>{m.body}</p>
                  </motion.article>
                );
              })}
            </div>
          </div>
        </section>

        <section className="landing-section persona-section">
          <div className="landing-inner">
            <motion.div className="section-intro" {...fadeUp(reduced)}>
              <p className="eyebrow">Built for the field and the office</p>
              <h2>Clear ownership from soil to subscription.</h2>
            </motion.div>
            <div className="persona-grid">
              {PERSONAS.map((p, i) => {
                const Icon = p.icon;
                return (
                  <motion.article key={p.role} className="persona-card" {...fadeUp(reduced, i * 0.07)}>
                    <span className="persona-icon"><Icon size={21} aria-hidden="true" /></span>
                    <h3>{p.role}</h3>
                    <p>{p.text}</p>
                  </motion.article>
                );
              })}
            </div>
          </div>
        </section>

        <section id="assistant" className="landing-section assistant-section">
          <div className="landing-inner assistant-layout">
            <motion.div {...fadeUp(reduced)}>
              <p className="eyebrow">AGRO · {t("assistant.tagline")}</p>
              <h2>Context-aware answers, grounded in your farm — never in someone else's.</h2>
              <p className="section-lead">
                Ask AGRO about zone trust, irrigation advice, open alerts or tasks. AGRO receives a minimised,
                tenant-isolated snapshot of the zones you are allowed to see.
              </p>
              <ul className="check-feature-list">
                <li><CheckCircle2 size={17} aria-hidden="true" /><span><strong>Powered by Gemini through the backend.</strong> The API key stays server-side in platform secrets and is never sent to the browser.</span></li>
                <li><CheckCircle2 size={17} aria-hidden="true" /><span><strong>Advisory-only and transparent.</strong> Answers carry uncertainty and safety notices. If the provider is unavailable or quota-limited, AGRO says so and serves a deterministic explanation.</span></li>
                <li><CheckCircle2 size={17} aria-hidden="true" /><span><strong>Gated per organisation.</strong> Disabled by default until a platform owner approves enablement for that tenant.</span></li>
                <li><CheckCircle2 size={17} aria-hidden="true" /><span><strong>No actuation.</strong> It cannot switch pumps, valves or any physical equipment.</span></li>
              </ul>
            </motion.div>
            <motion.div className="assistant-preview" {...fadeUp(reduced, 0.1)} aria-label="Illustrative AGRO conversation preview">
              <div className="preview-head">
                <span className="preview-avatar"><Sparkles size={16} /></span>
                <div><strong>AGRO</strong><small>Illustrative preview · advisory only</small></div>
                <Badge tone="violet">Advisory</Badge>
              </div>
              <div className="preview-bubble user">What should I check in the East block before irrigating?</div>
              <div className="preview-bubble assistant">
                <p>The latest East reading is flagged <strong>Amber</strong> with a clock-skew flag, so irrigation advice is paused. Walk the block, confirm the sensor clock and probe placement, then re-check once fresh validated readings arrive.</p>
                <span className="preview-meta">Illustrative text · not live data</span>
              </div>
              <div className="preview-input" aria-hidden="true"><span>Ask AGRO about your zones…</span><span className="preview-send">↑</span></div>
            </motion.div>
          </div>
        </section>

        <section id="security" className="landing-section security-section">
          <div className="landing-inner">
            <motion.div className="section-intro" {...fadeUp(reduced)}>
              <p className="eyebrow">Security & tenancy</p>
              <h2>Isolation that is enforced, not assumed.</h2>
              <p>Security decisions happen in PostgreSQL row-level policies and backend authorisation — never in the browser alone.</p>
            </motion.div>
            <div className="security-grid">
              {[
                { icon: Lock, title: "PostgreSQL row-level security", body: "Tenant context is set per transaction. A least-privilege runtime database role cannot bypass RLS." },
                { icon: Radio, title: "Hardened MQTT", body: "Per-device broker users, client-ID pinning and topic ACLs. Unauthorised publishes and subscribes are denied." },
                { icon: ShieldCheck, title: "Role & farm scoping", body: "Owner, admin, manager, field employee, viewer and consultant permissions are checked server-side on every request." },
                { icon: Handshake, title: "Audited service grants", body: "Platform support access is explicit, farm-scoped, time-bound and appears in the audit trail." },
                { icon: History, title: "Append-only audit log", body: "Sign-ins, exports, device changes, grants, closures and entitlement gates are recorded with actor and reason." },
                { icon: MessageSquare, title: "Validated ingestion", body: "Malformed, unknown, out-of-range or stale payloads never become readings — they are dead-lettered for controlled triage." },
              ].map((s, i) => {
                const Icon = s.icon;
                return (
                  <motion.article key={s.title} className="security-card" {...fadeUp(reduced, (i % 3) * 0.06)}>
                    <span className="security-icon"><Icon size={19} aria-hidden="true" /></span>
                    <h3>{s.title}</h3>
                    <p>{s.body}</p>
                  </motion.article>
                );
              })}
            </div>
          </div>
        </section>

        <section className="landing-cta">
          <div className="landing-inner cta-card">
            <div>
              <p className="eyebrow">Ready when you are</p>
              <h2>Sign in to your workspace.</h2>
              <p>Use the account provided by your organisation owner or platform administrator.</p>
            </div>
            <div className="cta-actions">
              <Link to={me ? "/app" : "/login"} className="btn btn-primary btn-lg">
                {me ? "Open workspace" : "Sign in"} <ArrowRight size={17} />
              </Link>
              <p className="muted small">Invited? Open the single-use invitation link from your administrator.</p>
            </div>
          </div>
        </section>
      </main>

      <footer className="landing-footer">
        <div className="landing-inner footer-inner">
          <div className="brand">
            <span className="brand-mark"><Leaf size={18} strokeWidth={2.2} /></span>
            <span className="brand-text"><strong>TrustFarm</strong><small>INNOVA</small></span>
          </div>
          <p>Trust-gated agriculture intelligence. Advisory only — always verify field conditions before acting.</p>
          <Link to="/login" className="footer-link">{t("landing.signIn")}</Link>
        </div>
      </footer>
    </div>
  );
}
