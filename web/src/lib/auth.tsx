import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, api, authApi, clearSession, getOrgHeader, hasToken, setOrgHeader } from "./api";
import type { Me } from "./types";

type AuthContextValue = {
  me: Me | null;
  loading: boolean;
  /** Set when restoring an existing session failed for a transient (non-auth) reason. */
  bootError: string | null;
  /** True when a platform staff member entered a customer tenant via a service grant. */
  isGrantContext: boolean;
  isPlatform: boolean;
  login: (email: string, password: string, mfaCode?: string, orgId?: number) => Promise<Me>;
  logout: (allSessions?: boolean) => Promise<void>;
  refreshMe: () => Promise<Me | null>;
  retrySession: () => Promise<void>;
  switchWorkspace: (orgId: number) => Promise<Me>;
  enterGrantWorkspace: (orgId: number) => Promise<Me>;
  can: (...perms: string[]) => boolean;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function isAuthFailure(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 401 || err.status === 403);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState<boolean>(hasToken());
  const [bootError, setBootError] = useState<string | null>(null);
  const mounted = useRef(true);

  const restoreSession = useCallback(async (): Promise<Me | null> => {
    if (!hasToken()) {
      setMe(null);
      setBootError(null);
      setLoading(false);
      return null;
    }
    setLoading(true);
    setBootError(null);
    try {
      const profile = await api.me();
      if (mounted.current) {
        setMe(profile);
        setBootError(null);
      }
      return profile;
    } catch (err) {
      if (mounted.current) {
        // Only discard credentials when the server explicitly rejected the session.
        // Network blips and 5xx responses keep the stored tokens so a retry can recover.
        if (isAuthFailure(err)) {
          clearSession();
          setMe(null);
          setBootError(null);
        } else {
          setBootError(err instanceof Error ? err.message : "Could not reach TrustFarm to restore your session");
        }
      }
      return null;
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    void restoreSession();
    const onUnauthorized = () => {
      clearSession();
      setMe(null);
      setLoading(false);
      setBootError(null);
    };
    window.addEventListener("tf:unauthorized", onUnauthorized);
    return () => {
      cancelled = true;
      void cancelled;
      mounted.current = false;
      window.removeEventListener("tf:unauthorized", onUnauthorized);
    };
  }, [restoreSession]);

  const login = useCallback(async (email: string, password: string, mfaCode?: string, orgId?: number): Promise<Me> => {
    const res = await authApi.login(email, password, mfaCode, orgId);
    try {
      // The login response user carries membership summaries; /me adds active org permissions.
      const profile = await api.me();
      setBootError(null);
      setMe(profile);
      setLoading(false);
      return profile;
    } catch (err) {
      // The session itself succeeded; keep it and surface the profile retrieval failure.
      clearSession();
      throw err;
    }
  }, []);

  const logout = useCallback(async (allSessions = false): Promise<void> => {
    await authApi.logout(allSessions);
    setMe(null);
    setBootError(null);
  }, []);

  const refreshMe = useCallback(async (): Promise<Me | null> => restoreSession(), [restoreSession]);
  const retrySession = useCallback(async (): Promise<void> => { await restoreSession(); }, [restoreSession]);

  const switchWorkspace = useCallback(async (orgId: number): Promise<Me> => {
    const previous = getOrgHeader();
    setOrgHeader(orgId);
    try {
      const profile = await api.me();
      setMe(profile);
      return profile;
    } catch (err) {
      setOrgHeader(previous);
      throw err;
    }
  }, []);

  const enterGrantWorkspace = useCallback(async (orgId: number): Promise<Me> => {
    // Restore the previous workspace header if entering the grant workspace fails so the
    // next request is never silently scoped to a tenant the actor did not switch into.
    const previous = getOrgHeader();
    setOrgHeader(orgId);
    try {
      const profile = await api.me();
      setMe(profile);
      return profile;
    } catch (err) {
      setOrgHeader(previous);
      throw err;
    }
  }, []);

  const can = useCallback((...perms: string[]): boolean => {
    if (!me) return false;
    const set = me.permissions || [];
    return perms.some((p) => set.includes(p));
  }, [me]);

  const value = useMemo<AuthContextValue>(() => {
    const active = me?.active_org;
    const isGrantContext = Boolean(
      me && active?.type === "customer" &&
      ["platform_owner", "platform_admin", "support_agent", "technician"].includes(me.membership_role),
    );
    return {
      me,
      loading,
      bootError,
      isGrantContext,
      isPlatform: active?.type === "platform",
      login,
      logout,
      refreshMe,
      retrySession,
      switchWorkspace,
      enterGrantWorkspace,
      can,
    };
  }, [me, loading, bootError, login, logout, refreshMe, retrySession, switchWorkspace, enterGrantWorkspace, can]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
