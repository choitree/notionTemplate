/** 앱 전역 상태: 저장소, 로그인 사용자, 워크스페이스, 알림 */
import { createClient } from '@supabase/supabase-js';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { MemoryRepo } from '../data/memoryRepo';
import type { Repo } from '../data/repo';
import { SupabaseRepo, supabaseAuth } from '../data/supabaseRepo';
import type { User, Workspace } from '../data/types';

declare global {
  interface Window {
    GAGYEBU_CONFIG?: { supabaseUrl?: string; supabaseAnonKey?: string };
  }
}

export function createRepo(): Repo {
  const cfg = typeof window !== 'undefined' ? (window.GAGYEBU_CONFIG ?? {}) : {};
  const url = cfg.supabaseUrl || import.meta.env.VITE_SUPABASE_URL || '';
  const key = cfg.supabaseAnonKey || import.meta.env.VITE_SUPABASE_ANON_KEY || '';
  if (url && key) {
    const client = createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' } });
    return new SupabaseRepo(client, supabaseAuth(client));
  }
  return new MemoryRepo({ storageKey: 'gagyebu-v2-demo' });
}

interface AppState {
  repo: Repo;
  user: User | null;
  ready: boolean;
  workspaces: Workspace[];
  workspace: Workspace | null;
  selectWorkspace(id: string): void;
  refreshWorkspaces(): Promise<void>;
  /** 데이터가 바뀌면 올림 → 화면들이 다시 읽음 */
  version: number;
  bump(): void;
  toast(msg: string): void;
  error(e: unknown): void;
}

const Ctx = createContext<AppState | null>(null);
const WS_KEY = 'gagyebu-v2-workspace';

export function AppProvider({ repo, children }: { repo: Repo; children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [wsId, setWsId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(WS_KEY);
    } catch {
      return null;
    }
  });
  const [version, setVersion] = useState(0);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg((m) => (m === msg ? null : m)), 2800);
  }, []);
  const error = useCallback((e: unknown) => toast(e instanceof Error ? e.message : String(e)), [toast]);

  const refreshWorkspaces = useCallback(async () => {
    const list = await repo.listWorkspaces();
    setWorkspaces(list);
    setWsId((cur) => (cur && list.some((w) => w.id === cur) ? cur : (list[0]?.id ?? null)));
  }, [repo]);

  useEffect(() => {
    let alive = true;
    repo.auth.user().then(async (u) => {
      if (!alive) return;
      setUser(u);
      if (u) await refreshWorkspaces().catch(error);
      setReady(true);
    });
    const off = repo.auth.onChange(async (u) => {
      setUser(u);
      if (u) await refreshWorkspaces().catch(error);
      else setWorkspaces([]);
    });
    return () => {
      alive = false;
      off();
    };
  }, [repo, refreshWorkspaces, error]);

  useEffect(() => {
    try {
      if (wsId) localStorage.setItem(WS_KEY, wsId);
    } catch {
      /* 무시 */
    }
  }, [wsId]);

  const value = useMemo<AppState>(
    () => ({
      repo,
      user,
      ready,
      workspaces,
      workspace: workspaces.find((w) => w.id === wsId) ?? null,
      selectWorkspace: setWsId,
      refreshWorkspaces,
      version,
      bump: () => setVersion((v) => v + 1),
      toast,
      error,
    }),
    [repo, user, ready, workspaces, wsId, refreshWorkspaces, version, toast, error],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      {toastMsg && (
        <div className="toast" role="status">
          {toastMsg}
        </div>
      )}
    </Ctx.Provider>
  );
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('AppProvider 밖');
  return v;
}

/** 비동기 데이터 읽기: [값, 다시 읽기]. deps 나 version 이 바뀌면 다시 읽음 */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[], initial: T): [T, boolean, () => void] {
  const { version, error } = useApp();
  const [value, setValue] = useState<T>(initial);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    load()
      .then((v) => alive && setValue(v))
      .catch((e) => alive && error(e))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, version, tick]);
  return [value, loading, () => setTick((t) => t + 1)];
}

/** 해시 라우터: #/transactions?month=2026-11 */
export function useRoute(): { name: string; params: URLSearchParams } {
  const parse = () => {
    const h = location.hash.replace(/^#\/?/, '');
    if (/(^|&)(access_token|error_description)=/.test(h)) return { name: 'overview', params: new URLSearchParams() };
    const [name, qs] = h.split('?');
    return { name: name || 'overview', params: new URLSearchParams(qs ?? '') };
  };
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => setRoute(parse());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export const go = (name: string, params?: Record<string, string>) => {
  const qs = params ? `?${new URLSearchParams(params)}` : '';
  location.hash = `#/${name}${qs}`;
};
