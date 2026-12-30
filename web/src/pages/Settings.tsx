import { useState } from 'react';
import { useApp, useLoad } from '../app/state';
import { Modal } from '../components/ui';
import { MemoryRepo } from '../data/memoryRepo';
import type { Category } from '../data/types';
import { importLegacy, isLegacyData } from '../services/legacy';
import { WorkspaceForm } from './WorkspaceForm';

export function SettingsPage() {
  const { repo, workspace, error, toast, bump, refreshWorkspaces } = useApp();
  const ws = workspace!;
  const [categories, , reloadCats] = useLoad(() => repo.listCategories(ws.id), [ws.id], [] as Category[]);
  const [newWs, setNewWs] = useState(false);
  const [newCat, setNewCat] = useState({ name: '', flow: 'expense' as 'expense' | 'income' });
  const [warn, setWarn] = useState(Math.round(ws.settings.warn * 100));
  const [alert, setAlert] = useState(Math.round(ws.settings.alert * 100));
  const [lookback, setLookback] = useState(ws.settings.lookback);
  const [busy, setBusy] = useState(false);

  const toggleRecurring = async (c: Category) => {
    try {
      await repo.saveCategory({ ...c, is_recurring: !c.is_recurring });
      reloadCats();
      bump();
    } catch (e) {
      error(e);
    }
  };
  const addCategory = async () => {
    if (!newCat.name.trim()) return;
    try {
      await repo.saveCategory({ workspace_id: ws.id, name: newCat.name.trim(), flow: newCat.flow, is_recurring: false });
      setNewCat({ ...newCat, name: '' });
      reloadCats();
    } catch (e) {
      error(e);
    }
  };
  const saveThresholds = async () => {
    if (!(warn > 0) || !(alert > warn)) return error('경고 기준은 주의 기준보다 커야 합니다.');
    try {
      await repo.updateWorkspace(ws.id, { settings: { warn: warn / 100, alert: alert / 100, lookback } });
      await refreshWorkspaces();
      toast('기준을 저장했습니다.');
    } catch (e) {
      error(e);
    }
  };
  const importLegacyFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const data: unknown = JSON.parse(await file.text());
      if (!isLegacyData(data)) throw new Error('예전 가계부의 JSON 백업 파일이 아닙니다.');
      if (!confirm(`거래 ${data.transactions.length}건, 일정 ${data.events?.length ?? 0}건을 “${ws.name}”에 가져옵니다. 계속할까요?`)) return;
      const r = await importLegacy(repo, ws, data);
      toast(`“${r.account.name}” 계좌에 거래 ${r.transactions}건, 활동 ${r.activities}개를 가져왔습니다.`);
      bump();
    } catch (e) {
      error(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>설정</h1>
          <div className="sub">
            {ws.name} · 내 역할: {ws.role === 'owner' ? '소유자' : ws.role}
          </div>
        </div>
        <button className="btn" onClick={() => setNewWs(true)}>
          + 새 워크스페이스
        </button>
      </div>
      <div className="grid grid-2">
        <div className="card">
          <h2>워크스페이스</h2>
          <p className="hint">개인 생활·가족·사업체를 워크스페이스로 나눌 수 있습니다</p>
          <WorkspaceForm key={ws.id} initial={ws} />
        </div>
        <div className="card">
          <h2>고정비 이상 기준</h2>
          <p className="hint">청구서 통화로 예년 같은 달(추세 보정)과 비교한 초과 비율</p>
          <div className="row">
            <label className="field">
              주의 (%)
              <input type="number" min={1} max={200} value={warn} onChange={(e) => setWarn(Number(e.target.value))} style={{ width: 90 }} />
            </label>
            <label className="field">
              경고 (%)
              <input type="number" min={1} max={300} value={alert} onChange={(e) => setAlert(Number(e.target.value))} style={{ width: 90 }} />
            </label>
            <label className="field">
              비교 연도
              <select value={lookback} onChange={(e) => setLookback(Number(e.target.value))}>
                {[1, 2, 3].map((n) => (
                  <option key={n} value={n}>
                    {n}년
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button className="btn mt" onClick={saveThresholds}>
            저장
          </button>
          <h2 className="mt">예전 가계부 데이터 가져오기</h2>
          <p className="hint">예전 버전의 “데이터 → JSON 백업 저장”으로 받은 파일</p>
          <input type="file" accept=".json,application/json" disabled={busy} onChange={(e) => importLegacyFile(e.target.files?.[0])} />
          {repo instanceof MemoryRepo && (
            <>
              <h2 className="mt">데모 데이터</h2>
              <p className="hint">데모 모드는 이 브라우저에만 저장합니다</p>
              <button
                className="btn danger"
                onClick={async () => {
                  if (!confirm('데모 데이터를 모두 지울까요?')) return;
                  repo.reset();
                  await refreshWorkspaces();
                }}
              >
                데모 데이터 모두 지우기
              </button>
            </>
          )}
        </div>
      </div>
      <div className="card mt">
        <div className="card-head">
          <div>
            <h2>카테고리</h2>
            <p className="hint" style={{ margin: 0 }}>
              “고정비”로 체크한 항목이 3개년 점검 대상입니다
            </p>
          </div>
          <div className="row">
            <input type="text" placeholder="새 카테고리" value={newCat.name} onChange={(e) => setNewCat({ ...newCat, name: e.target.value })} style={{ width: 140 }} />
            <select value={newCat.flow} onChange={(e) => setNewCat({ ...newCat, flow: e.target.value as 'expense' | 'income' })}>
              <option value="expense">지출</option>
              <option value="income">수입</option>
            </select>
            <button className="btn" onClick={addCategory}>
              추가
            </button>
          </div>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>이름</th>
                <th>구분</th>
                <th>고정비</th>
              </tr>
            </thead>
            <tbody>
              {categories.map((c) => (
                <tr key={c.id}>
                  <td>
                    <span className="dot" style={{ background: c.color ?? 'var(--axis)', marginRight: 6 }} />
                    {c.name}
                  </td>
                  <td>{c.flow === 'income' ? '수입' : '지출'}</td>
                  <td>{c.flow === 'expense' && <input type="checkbox" aria-label={`${c.name} 고정비`} checked={c.is_recurring} onChange={() => toggleRecurring(c)} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {newWs && (
        <Modal title="새 워크스페이스" onClose={() => setNewWs(false)}>
          <WorkspaceForm onDone={() => setNewWs(false)} submitLabel="만들기" />
        </Modal>
      )}
    </>
  );
}
