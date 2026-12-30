import { useApp, useRoute } from './app/state';
import { AccountsPage } from './pages/Accounts';
import { ImportPage } from './pages/Import';
import { LoginPage } from './pages/Login';
import { OverviewPage } from './pages/Overview';
import { SettingsPage } from './pages/Settings';
import { TransactionsPage } from './pages/Transactions';
import { WorkspaceForm } from './pages/WorkspaceForm';

const NAV: [string, string][] = [
  ['overview', '개요'],
  ['transactions', '거래'],
  ['accounts', '계좌'],
  ['import', '가져오기'],
  ['settings', '설정'],
];

export function App() {
  const { repo, user, ready, workspaces, workspace, selectWorkspace } = useApp();
  const { name } = useRoute();

  let body;
  if (!ready) body = <div className="empty">불러오는 중…</div>;
  else if (!user) body = <LoginPage />;
  else if (!workspaces.length)
    body = (
      <div className="card center-card">
        <h2 style={{ fontSize: 20 }}>워크스페이스 만들기</h2>
        <p className="hint">돈과 일정을 관리할 공간입니다. 개인 생활·가족·사업체를 따로 만들 수 있고, 나중에 더 추가할 수 있습니다.</p>
        <WorkspaceForm submitLabel="시작하기" />
      </div>
    );
  else if (!workspace) body = <div className="empty">워크스페이스를 고르세요.</div>;
  else {
    const Page = { overview: OverviewPage, transactions: TransactionsPage, accounts: AccountsPage, import: ImportPage, settings: SettingsPage }[name] ?? OverviewPage;
    body = <Page key={workspace.id} />;
  }

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-mark">₩$</span>가계부 캘린더
          </div>
          {user && workspace && (
            <nav className="nav" aria-label="메뉴">
              {NAV.map(([k, label]) => (
                <a key={k} href={`#/${k}`} className={name === k || (k === 'overview' && !NAV.some(([n]) => n === name)) ? 'active' : ''}>
                  {label}
                </a>
              ))}
            </nav>
          )}
          <div className="top-right">
            {user && workspaces.length > 0 && (
              <select aria-label="워크스페이스" value={workspace?.id ?? ''} onChange={(e) => selectWorkspace(e.target.value)}>
                {workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            )}
            {user && repo.kind === 'supabase' && (
              <button className="btn small" onClick={() => repo.auth.signOut()} title={user.email ?? ''}>
                로그아웃
              </button>
            )}
          </div>
        </div>
      </header>
      <main>
        {repo.kind === 'memory' && user && (
          <div className="notice warn" style={{ marginBottom: 16 }}>
            데모 모드: 로그인 설정(config.js)이 없어 이 브라우저에만 저장합니다.
          </div>
        )}
        {body}
      </main>
    </>
  );
}
