import { lazy, Suspense, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useAuth } from "./lib/auth";
import Shell from "./components/Shell";
import Landing from "./pages/Landing";
import { AccessDeniedPage, NotFoundPage, PublicNotFoundPage, RouteFallback, WorkspaceSplash } from "./pages/Misc";

const LoginPage = lazy(() => import("./pages/AuthPages").then((m) => ({ default: m.LoginPage })));
const AcceptInvitationPage = lazy(() => import("./pages/AuthPages").then((m) => ({ default: m.AcceptInvitationPage })));
const ResetPasswordPage = lazy(() => import("./pages/AuthPages").then((m) => ({ default: m.ResetPasswordPage })));

const CustomerOverview = lazy(() => import("./pages/Overview").then((m) => ({ default: m.CustomerOverview })));
const PlatformOverview = lazy(() => import("./pages/Overview").then((m) => ({ default: m.PlatformOverview })));
const FarmsPage = lazy(() => import("./pages/Farms"));
const FieldPage = lazy(() => import("./pages/Field"));
const AlertsPage = lazy(() => import("./pages/Alerts"));
const TasksPage = lazy(() => import("./pages/Tasks"));
const DevicesRoute = lazy(() => import("./pages/Devices"));
const CropsPage = lazy(() => import("./pages/Crops"));
const AssistantPage = lazy(() => import("./pages/Assistant"));
const ChatPage = lazy(() => import("./pages/Chat"));
const ReportsPage = lazy(() => import("./pages/Reports"));
const PeoplePage = lazy(() => import("./pages/People"));
const AuditPage = lazy(() => import("./pages/Audit"));
const SupportRoute = lazy(() => import("./pages/Support"));
const SettingsPage = lazy(() => import("./pages/Settings"));
const PlatformCustomersPage = lazy(() => import("./pages/PlatformCustomers"));
const FleetPage = lazy(() => import("./pages/Fleet"));
const DeadLettersPage = lazy(() => import("./pages/DeadLetters"));
const WorkOrdersPage = lazy(() => import("./pages/WorkOrders"));
const GrantsPage = lazy(() => import("./pages/Grants"));
const ModelsPage = lazy(() => import("./pages/Models"));

function Lazy({ children }: { children: ReactNode }) {
  return <Suspense fallback={<RouteFallback />}>{children}</Suspense>;
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { me, loading, bootError, retrySession, logout } = useAuth();
  const location = useLocation();
  if (loading && !me) return <WorkspaceSplash label="Restoring your session…" />;
  if (!me && bootError) {
    return (
      <WorkspaceSplash
        label="Could not restore your session"
        detail={`${bootError}. Your sign-in was not discarded — retry when the connection is available.`}
        onRetry={() => void retrySession()}
        onSignOut={() => void logout()}
      />
    );
  }
  if (!me) {
    return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  }
  return <>{children}</>;
}

function Guard({ perms, children }: { perms: string[]; children: ReactNode }) {
  const { me, can } = useAuth();
  if (!me) return <Navigate to="/login" replace />;
  if (perms.length > 0 && !can(...perms)) return <AccessDeniedPage />;
  return <>{children}</>;
}

function OverviewSwitch() {
  const { isPlatform } = useAuth();
  return isPlatform ? <PlatformOverview /> : <CustomerOverview />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/login" element={<Lazy><LoginPage /></Lazy>} />
      <Route path="/accept-invitation" element={<Lazy><AcceptInvitationPage /></Lazy>} />
      <Route path="/reset-password" element={<Lazy><ResetPasswordPage /></Lazy>} />

      <Route
        path="/app"
        element={(
          <RequireAuth>
            <Shell />
          </RequireAuth>
        )}
      >
        <Route index element={<Lazy><OverviewSwitch /></Lazy>} />
        <Route path="farms" element={<Guard perms={["farm.view", "zones.manage", "farms.manage"]}><Lazy><FarmsPage /></Lazy></Guard>} />
        <Route path="field" element={<Guard perms={["farm.view", "telemetry.view", "alerts.view"]}><Lazy><FieldPage /></Lazy></Guard>} />
        <Route path="alerts" element={<Guard perms={["alerts.view"]}><Lazy><AlertsPage /></Lazy></Guard>} />
        <Route path="tasks" element={<Guard perms={["tasks.view", "tasks.complete", "tasks.manage"]}><Lazy><TasksPage /></Lazy></Guard>} />
        <Route path="devices" element={<Guard perms={["devices.view", "devices.manage", "platform.devices", "workorders.manage"]}><Lazy><DevicesRoute /></Lazy></Guard>} />
        <Route path="crops" element={<Guard perms={["crops.view", "crops.manage", "equipment.manage"]}><Lazy><CropsPage /></Lazy></Guard>} />
        <Route path="assistant" element={<Guard perms={["assistant.use", "assistant.use_limited"]}><Lazy><AssistantPage /></Lazy></Guard>} />
        <Route path="chat" element={<Guard perms={["chat.use", "chat.use_readonly"]}><Lazy><ChatPage /></Lazy></Guard>} />
        <Route path="reports" element={<Guard perms={["reports.view", "exports.create"]}><Lazy><ReportsPage /></Lazy></Guard>} />
        <Route path="people" element={<Guard perms={["members.manage"]}><Lazy><PeoplePage /></Lazy></Guard>} />
        <Route path="audit" element={<Guard perms={["audit.view", "platform.audit.view", "org.manage"]}><Lazy><AuditPage /></Lazy></Guard>} />
        <Route path="support" element={<Guard perms={["tickets.view", "tickets.create", "tickets.manage"]}><Lazy><SupportRoute /></Lazy></Guard>} />
        <Route path="settings" element={<Lazy><SettingsPage /></Lazy>} />

        <Route path="customers" element={<Guard perms={["orgs.manage", "platform.support", "platform.audit.view", "tickets.manage"]}><Lazy><PlatformCustomersPage /></Lazy></Guard>} />
        <Route path="fleet" element={<Guard perms={["platform.audit.view", "platform.support", "orgs.manage", "tickets.manage", "workorders.manage"]}><Lazy><FleetPage /></Lazy></Guard>} />
        <Route path="dead-letters" element={<Guard perms={["platform.devices", "platform.audit.view", "orgs.manage"]}><Lazy><DeadLettersPage /></Lazy></Guard>} />
        <Route path="work-orders" element={<Guard perms={["workorders.request", "farm.view", "workorders.manage"]}><Lazy><WorkOrdersPage /></Lazy></Guard>} />
        <Route path="grants" element={<Guard perms={["grants.manage", "org.manage", "platform.support", "workorders.manage", "orgs.manage"]}><Lazy><GrantsPage /></Lazy></Guard>} />
        <Route path="models" element={<Guard perms={["assistant.models"]}><Lazy><ModelsPage /></Lazy></Guard>} />

        <Route path="*" element={<NotFoundPage />} />
      </Route>

      <Route path="*" element={<PublicNotFoundPage />} />
    </Routes>
  );
}
