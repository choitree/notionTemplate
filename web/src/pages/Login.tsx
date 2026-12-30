import { useState, type FormEvent } from 'react';
import { useApp } from '../app/state';

export function LoginPage() {
  const { repo, error } = useApp();
  const [tab, setTab] = useState<'login' | 'signup' | 'link'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      if (tab === 'login') await repo.auth.signIn(email, password);
      else if (tab === 'signup') {
        const r = await repo.auth.signUp(email, password);
        if (r.needsConfirm) setMsg({ kind: 'ok', text: `${email}로 인증 메일을 보냈습니다. 메일의 링크를 누르면 가입이 끝나고 로그인됩니다.` });
      } else {
        await repo.auth.sendMagicLink(email);
        setMsg({ kind: 'ok', text: `${email}로 로그인 링크를 보냈습니다. 이 기기에서 메일의 링크를 눌러 주세요.` });
      }
    } catch (err) {
      setMsg({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
      if (!(err instanceof Error)) error(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card center-card">
      <h2 style={{ fontSize: 20 }}>가계부 캘린더</h2>
      <p className="hint">한국·미국 카드와 계좌를 한곳에서. 로그인하면 여러 기기에서 같은 데이터를 봅니다.</p>
      <div className="seg" style={{ marginBottom: 12 }}>
        {(['login', 'signup', 'link'] as const).map((t) => (
          <button key={t} type="button" className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {{ login: '로그인', signup: '회원가입', link: '이메일 링크' }[t]}
          </button>
        ))}
      </div>
      <form className="form" onSubmit={submit}>
        <label className="field">
          이메일
          <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        {tab !== 'link' && (
          <label className="field">
            비밀번호
            <input
              type="password"
              required
              minLength={6}
              autoComplete={tab === 'signup' ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        )}
        {tab === 'link' && <p className="small muted" style={{ margin: 0 }}>비밀번호 없이, 메일로 받은 링크를 눌러 로그인합니다.</p>}
        {msg && <div className={`notice ${msg.kind === 'error' ? 'error' : ''}`}>{msg.text}</div>}
        <button className="btn primary" disabled={busy}>
          {{ login: '로그인', signup: '가입하기', link: '로그인 링크 받기' }[tab]}
        </button>
      </form>
    </div>
  );
}
