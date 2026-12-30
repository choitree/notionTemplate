import { useState, type FormEvent } from 'react';
import { useApp } from '../app/state';
import { CURRENCIES } from '../components/ui';
import type { Workspace, WorkspaceKind } from '../data/types';

const KINDS: [WorkspaceKind, string][] = [
  ['personal', '개인 생활'],
  ['family', '가족'],
  ['business', '사업'],
  ['assets', '자산'],
];
const ZONES = ['Asia/Seoul', 'America/Los_Angeles', 'America/Denver', 'America/Chicago', 'America/New_York', 'Pacific/Honolulu'];

/** 워크스페이스 만들기·고치기 */
export function WorkspaceForm({ initial, onDone, submitLabel }: { initial?: Workspace; onDone?(ws: Workspace): void; submitLabel?: string }) {
  const { repo, refreshWorkspaces, selectWorkspace, error, toast } = useApp();
  const [name, setName] = useState(initial?.name ?? '개인 생활');
  const [kind, setKind] = useState<WorkspaceKind>(initial?.kind ?? 'personal');
  const [currency, setCurrency] = useState(initial?.base_currency ?? 'KRW');
  const [country, setCountry] = useState(initial?.country ?? 'KR');
  const [zone, setZone] = useState(initial?.time_zone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Seoul'));
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const fields = { name: name.trim(), kind, base_currency: currency, country, time_zone: zone };
      if (initial) {
        await repo.updateWorkspace(initial.id, fields);
        await refreshWorkspaces();
        toast('저장했습니다.');
        onDone?.({ ...initial, ...fields });
      } else {
        const ws = await repo.createWorkspace(fields);
        await refreshWorkspaces();
        selectWorkspace(ws.id);
        toast(`“${ws.name}” 워크스페이스를 만들었습니다.`);
        onDone?.(ws);
      }
    } catch (err) {
      error(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="form" onSubmit={submit}>
      <label className="field">
        이름
        <input type="text" required value={name} onChange={(e) => setName(e.target.value)} placeholder="개인 생활, 미국 생활, 사업체 A…" />
      </label>
      <div className="two">
        <label className="field">
          종류
          <select value={kind} onChange={(e) => setKind(e.target.value as WorkspaceKind)}>
            {KINDS.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          보고 통화 (기본 표시 순서)
          <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {CURRENCIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="two">
        <label className="field">
          나라
          <select value={country ?? ''} onChange={(e) => setCountry(e.target.value)}>
            <option value="KR">한국</option>
            <option value="US">미국</option>
            <option value="JP">일본</option>
          </select>
        </label>
        <label className="field">
          시간대
          <select value={zone} onChange={(e) => setZone(e.target.value)}>
            {[...new Set([zone, ...ZONES])].map((z) => (
              <option key={z}>{z}</option>
            ))}
          </select>
        </label>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        보고 통화는 어떤 통화를 먼저 보여줄지만 정합니다. 다른 통화 금액은 환산하지 않고 나란히 보여줍니다.
      </p>
      <div>
        <button className="btn primary" disabled={busy}>
          {submitLabel ?? (initial ? '저장' : '만들기')}
        </button>
      </div>
    </form>
  );
}
