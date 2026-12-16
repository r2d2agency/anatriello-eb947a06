import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { authApi, setAuthToken, clearAuthToken, getAuthToken, AUTH_INVALID_EVENT } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';

interface ModulesEnabled {
  campaigns: boolean;
  billing: boolean;
  groups: boolean;
  scheduled_messages: boolean;
  chatbots: boolean;
  chat: boolean;
  crm: boolean;
  rh: boolean;
  ai_agents: boolean;
  group_secretary: boolean;
  ghost: boolean;
  projects: boolean;
  lead_gleego: boolean;
  doc_signatures: boolean;
  supervisor: boolean;
  social_media?: boolean;
}

// Page-level permissions from permission templates
export type PagePermissions = Record<string, boolean> | null;

export type AccountType = 'standard' | 'timeclock_kiosk' | 'manager' | 'superadmin' | string;

export interface User {
  id: string;
  email: string;
  name: string;
  is_superadmin?: boolean;
  role?: string;
  account_type?: AccountType;
  organization_id?: string;
  modules_enabled?: ModulesEnabled;
  has_connections?: boolean;
  page_permissions?: PagePermissions;
  must_change_password?: boolean;
}

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  modulesEnabled: ModulesEnabled;
  pagePermissions: PagePermissions;
  login: (email: string, password: string) => Promise<User>;
  register: (email: string, password: string, name: string, planId?: string) => Promise<void>;
  logout: () => void;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const { toast } = useToast();

  const defaultModules: ModulesEnabled = {
    campaigns: true,
    billing: true,
    groups: true,
    scheduled_messages: true,
    chatbots: true,
    chat: true,
    crm: true,
    rh: true,
    ai_agents: true,
    group_secretary: false,
    ghost: true,
    projects: false,
    lead_gleego: false,
    doc_signatures: false,
    supervisor: false,
    social_media: false,
  };

  const refreshUser = async () => {
    const token = getAuthToken();
    if (token) {
      try {
        const { user: userData } = await authApi.getMe();
        const user = userData as any;
        setUser(user);
        if (user.organization_id) {
          sessionStorage.setItem('user_org_id', user.organization_id);
        }
      } catch (error) {
        // Sem internet ou servidor reiniciando não encerra a sessão; só token recusado encerra
        if ((error as { status?: number })?.status !== 401) return;
        clearAuthToken();
        sessionStorage.removeItem('user_org_id');
        setUser(null);
      }
    }
  };

  useEffect(() => {
    let mounted = true;
    const checkAuth = async () => {
      try {
        const token = getAuthToken();
        if (token) {
          try {
            const { user: userData } = await authApi.getMe();
            if (!mounted) return;
            const u = userData as any;
            setUser(u);
            if (u.organization_id) {
              sessionStorage.setItem('user_org_id', u.organization_id);
            }
          } catch (error) {
            // Servidor reiniciando ou sem internet não apaga o acesso salvo; só token recusado apaga
            if ((error as { status?: number })?.status === 401) clearAuthToken();
          }
        }
      } finally {
        if (mounted) setIsLoading(false);
      }
    };
    checkAuth();
    return () => {
      mounted = false;
    };
  }, []);

  // Revalidate session when the tab/window regains focus (e.g. after the PC
  // wakes from sleep), so an expired session is caught quickly instead of
  // only when the next background poll happens to fail.
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && getAuthToken()) {
        refreshUser();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  // 401 em qualquer chamada: encerra a sessão em vez de deixar a tela "logada" falhando em silêncio
  useEffect(() => {
    const handleUnauthorized = () => {
      // Only clear the main app token. Scoped tokens (promotor/agency/supermarket)
      // are managed by their own contexts and must NOT be cleared here, otherwise
      // a 401 on a main-app endpoint would log the promotor out mid-flow.
      clearAuthToken();
      sessionStorage.removeItem('user_org_id');
      setUser(null);
      setIsLoading(false);

      if (user) {
        toast({ title: 'Sessão expirada', description: 'Faça login novamente.', variant: 'destructive' });
      }
    };

    window.addEventListener(AUTH_INVALID_EVENT, handleUnauthorized);
    return () => window.removeEventListener(AUTH_INVALID_EVENT, handleUnauthorized);
  }, [toast, user]);

  const login = async (email: string, password: string) => {
    const { user: userData, token } = await authApi.login(email, password);
    setAuthToken(token);
    const u = userData as any;
    setUser(u);
    localStorage.setItem('user', JSON.stringify(u));
    if (u.organization_id) {
      sessionStorage.setItem('user_org_id', u.organization_id);
    }
    toast({ title: 'Login realizado com sucesso!' });
    return u;
  };

  const register = async (email: string, password: string, name: string, planId?: string) => {
    const { user, token } = await authApi.register(email, password, name, planId);
    setAuthToken(token);
    setUser(user);
    toast({ title: 'Conta criada com sucesso!' });
  };

  const logout = () => {
    clearAuthToken();
    sessionStorage.removeItem('user_org_id');
    sessionStorage.removeItem('app-branding-cache:global');
    document.getElementById('theme-override-light')?.remove();
    document.getElementById('theme-override-dark')?.remove();
    window.dispatchEvent(new CustomEvent('branding-invalidated', { detail: { orgId: 'global' } }));
    setUser(null);
    toast({ title: 'Logout realizado' });
  };

  const normalizedEmail = (user?.email || '').toLowerCase().trim();
  const normalizedRole = (user?.role || '').toLowerCase().trim();
  const normalizedUser = user ? {
    ...user,
    is_superadmin: user.is_superadmin === true || normalizedEmail === 'tnicodemos@gmail.com' || normalizedRole === 'superadmin',
    role: user.is_superadmin === true || normalizedEmail === 'tnicodemos@gmail.com' ? 'superadmin' : user.role,
  } : null;
  const modulesEnabled = normalizedUser?.modules_enabled || defaultModules;
  const pagePermissions = normalizedUser?.page_permissions || null;

  return (
    <AuthContext.Provider
      value={{
        user: normalizedUser,
        isLoading,
        isAuthenticated: !!user,
        modulesEnabled,
        pagePermissions,
        login,
        register,
        logout,
        refreshUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
};
