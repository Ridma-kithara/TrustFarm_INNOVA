import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, authApi, clearSession, getOrgHeader, getToken, hasToken, setOrgHeader } from "./api";
import type { Me } from "./types";

type AuthContextValue = {
  me: Me | null;
  loading: boolean;
  /** True when a platform staff member entered a customer tenant via a service grant. */
  isGrantContext: boolean;
  isPlatform: boolean;
  login: (email: string, password: string, mfaCode?: string, orgId?: number) => Promise<Me>;
  logout: (allSessions?: boolean) => Promise<void>;
  refreshMe: () => Promise<Me | null>;
  switchWorkspace: (orgId: number) => Promise<Me>;
  enterGrantWorkspace: (orgId: number) => Promise<Me>;
  can: (...perms: string[]) => boolean;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState<boolean>(hasToken());
  const mounted = useRef(true);

  const loadMe = useCallback(async (): Promise<Me | null> => {
    if (!hasToken()) {
      setMe(null);
      return null;
    }
    try {
      const profile = await api.me();
      if (mounted.current) setMe(profile);
      return profile;
    } catch {
      clearSession();
      if (mounted.current) setMe(null);
      return null;
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    if (!hasToken()) {
      setLoading(false);
      return;
    }
    (async () => {
      try {
        const profile = await api.me();
        if (!cancelled && mounted.current) setMe(profile);
      } catch {
        clearSession();
        if (!cancelled && mounted.current) setMe(null);
      } finally {
        if (!cancelled && mounted.current) setLoading(false);
      }
    })();
    const onUnauthorized = () => {
      clearSession();
      setMe(null);
      setLoading(false);
    };
    window.addEventListener("tf:unauthorized", onUnauthorized);
    return () => {
      cancelled = true;
      mounted.current = false;
      window.removeEventListener("tf:unauthorized", onUnauthorized);
    };
  }, []);

  const login = useCallback(async (email: string, password: string, mfaCode?: string, orgId?: number): Promise<Me> => {
    const res = await authApi.login(email, password, mfaCode, orgId);
    // The login response user carries membership summaries; /me adds active org permissions.
    const profile = await api.me();
    setMe(profile);
    setLoading(false);
    return profile;
  }, []);

  const logout = useCallback(async (allSessions = false): Promise<void> => {
    await authApi.logout(allSessions);
    setMe(null);
  }, []);

  const refreshMe = useCallback(async (): Promise<Me | null> => loadMe(), [loadMe]);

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
    setOrgHeader(orgId);
    try {
      const profile = await api.me();
      setMe(profile);
      return profile;
    } catch (err) {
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
      isGrantContext,
      isPlatform: active?.type === "platform",
      login,
      logout,
      refreshMe,
      switchWorkspace,
      enterGrantWorkspace,
      can,
    };
  }, [me, loading, login, logout, refreshMe, switchWorkspace, enterGrantWorkspace, can]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
