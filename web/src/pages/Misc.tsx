import { useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, Compass, Leaf, ShieldAlert } from "lucide-react";
import { Button, Card, EmptyState } from "../components/ui";
import { useAuth } from "../lib/auth";

export function AccessDeniedPage({
  title = "You don't have access to this area",
  message,
}: {
  title?: string;
  message?: string;
}) {
  const { me, isPlatform } = useAuth();
  const navigate = useNavigate();
  const roleNote = me
    ? `You are signed in as ${me.membership_role.replace(/_/g, " ")} in ${me.active_org.name}.`
    : "Sign in with the right workspace role to continue.";
  return (
    <div className="page-stack">
      <Card className="state-page-card">
        <div className="state-page-icon" aria-hidden="true"><ShieldAlert size={30} /></div>
        <h1 className="page-title">{title}</h1>
        <p className="page-sub">
          {message || "This page requires a permission your role does not hold in the current workspace. Access is enforced by the server; nothing on this screen bypasses it."}
        </p>
        <p className="muted">{roleNote}</p>
        <div className="row wrap gap-sm center-row">
          <Button variant="primary" icon={<ArrowLeft size={15} />} onClick={() => navigate("/app", { replace: true })}>
            Back to overview
          </Button>
          {me && me.memberships.length > 1 && (
            <Button variant="secondary" icon={<Compass size={15} />} onClick={() => navigate(isPlatform ? "/app/customers" : "/app/settings", { replace: true })}>
              {isPlatform ? "Open customers" : "Switch workspace in settings"}
            </Button>
          )}
        </div>
        <p className="muted small">
          Need broader access? Ask an organisation owner or administrator to update your role, or return to the{" "}
          <Link to="/app/settings" className="text-link">settings page</Link> to switch workspace.
        </p>
      </Card>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <div className="page-stack">
      <Card className="state-page-card">
        <div className="state-page-icon" aria-hidden="true"><Leaf size={30} /></div>
        <p className="eyebrow">404</p>
        <h1 className="page-title">This field doesn't exist</h1>
        <p className="page-sub">
          The page you were looking for has moved, was archived, or never existed. Check the address or use the navigation to find your way back.
        </p>
        <div className="row wrap gap-sm center-row">
          <Link to="/" className="btn btn-primary btn-md"><span className="btn-label">Back to home</span></Link>
          <Link to="/app" className="btn btn-secondary btn-md"><span className="btn-label">Open workspace</span></Link>
        </div>
      </Card>
    </div>
  );
}

export function PublicNotFoundPage() {
  useEffect(() => { document.title = "Page not found · TrustFarm INNOVA"; }, []);
  return (
    <div className="public-not-found">
      <EmptyState
        icon={<Leaf size={26} />}
        title="Page not found"
        description="That link may be mistyped or expired. Return to the TrustFarm home page or sign in to your workspace."
        action={(
          <div className="row wrap gap-sm center-row">
            <Link to="/" className="btn btn-primary btn-md"><span className="btn-label">TrustFarm home</span></Link>
            <Link to="/login" className="btn btn-secondary btn-md"><span className="btn-label">Sign in</span></Link>
          </div>
        )}
      />
    </div>
  );
}

export function WorkspaceSplash({
  label = "Opening your workspace…", detail, onRetry, onSignOut,
}: { label?: string; detail?: string; onRetry?: () => void; onSignOut?: () => void }) {
  return (
    <div className="splash" role={detail ? "alert" : "status"} aria-live="polite">
      <div className="splash-mark" aria-hidden="true"><Leaf size={28} /></div>
      <strong className="splash-brand">TrustFarm</strong>
      <p>{label}</p>
      {detail && <p className="splash-detail">{detail}</p>}
      {onRetry && (
        <div className="splash-actions">
          <Button variant="primary" size="sm" onClick={onRetry}>Retry</Button>
          {onSignOut && <Button variant="ghost" size="sm" onClick={onSignOut}>Sign out</Button>}
        </div>
      )}
      {!detail && <div className="splash-bar" aria-hidden="true"><span /></div>}
    </div>
  );
}

export function RouteFallback() {
  return (
    <div className="splash">
      <div className="splash-mark" aria-hidden="true"><Leaf size={26} /></div>
      <p>Loading…</p>
    </div>
  );
}
