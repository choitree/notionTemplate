/**
 * 예전 프로토타입 데이터(JSON 백업 또는 클라우드 ledgers 행) → 새 모델
 *  - 계좌가 없던 데이터라 "예전 가계부 (통화)" 계좌 하나에 넣는다. 나중에 실제 계좌로 옮기면 된다
 *  - 여행·일정 → 활동, 거래의 eventId → 배분의 activity_id
 *  - 지출은 음수, 수입은 양수, 예전의 음수 지출(취소)은 양수 환불
 */
import type { Repo } from '../data/repo';
import type { Account, CommitRow, Workspace } from '../data/types';
import { merchantKey } from '../domain/importer/categorize';
import { toMinor } from '../domain/money';

export interface LegacyData {
  transactions: { id: string; date: string; type: 'expense' | 'income'; amount: number; category: string; memo?: string; tags?: string[]; eventId?: string | null }[];
  events?: { id: string; kind: 'trip' | 'event'; title: string; destination?: string; startDate: string; endDate?: string; tags?: string[] }[];
  categories?: { name: string; type: 'expense' | 'income'; recurring?: boolean; color?: string }[];
  settings?: { currency?: string; warn?: number; alert?: number; lookback?: number };
}

export function isLegacyData(v: unknown): v is LegacyData {
  return !!v && typeof v === 'object' && Array.isArray((v as LegacyData).transactions);
}

export async function importLegacy(repo: Repo, ws: Workspace, data: LegacyData): Promise<{ account: Account; transactions: number; activities: number }> {
  const currency = data.settings?.currency === 'USD' ? 'USD' : 'KRW';
  const account = await repo.saveAccount({
    workspace_id: ws.id,
    name: `예전 가계부 (${currency})`,
    kind: 'cash',
    institution: 'legacy',
    country: currency === 'USD' ? 'US' : 'KR',
    currency,
    last4: null,
  });

  // 카테고리: 이름으로 맞추고 없는 것은 만듦
  const cats = await repo.listCategories(ws.id);
  const catId = new Map(cats.map((c) => [`${c.flow}|${c.name}`, c.id]));
  const needed = new Map<string, { name: string; flow: 'expense' | 'income'; recurring: boolean; color: string | null }>();
  for (const c of data.categories ?? []) needed.set(`${c.type}|${c.name}`, { name: c.name, flow: c.type, recurring: !!c.recurring, color: c.color ?? null });
  for (const t of data.transactions) if (!needed.has(`${t.type}|${t.category}`)) needed.set(`${t.type}|${t.category}`, { name: t.category, flow: t.type, recurring: false, color: null });
  for (const [key, c] of needed) {
    if (catId.has(key)) continue;
    const saved = await repo.saveCategory({ workspace_id: ws.id, name: c.name, flow: c.flow, is_recurring: c.recurring, color: c.color });
    catId.set(key, saved.id);
  }

  // 일정 → 활동
  const actId = new Map<string, string>();
  for (const e of data.events ?? []) {
    const a = await repo.saveActivity({
      workspace_id: ws.id,
      kind: e.kind === 'trip' ? 'trip' : 'event',
      title: e.title,
      starts_on: e.startDate,
      ends_on: e.endDate || e.startDate,
      country: null,
      place: e.destination || null,
      tags: e.tags ?? [],
    });
    actId.set(e.id, a.id);
  }

  const rows: CommitRow[] = data.transactions
    .filter((t) => t.amount)
    .map((t, i) => {
      const minor = toMinor(Math.abs(t.amount), currency);
      const refund = t.type === 'expense' && t.amount < 0;
      const amount_minor = t.type === 'income' ? minor : refund ? minor : -minor;
      return {
        posted_on: t.date,
        amount_minor,
        description: t.memo || t.category,
        merchant_key: merchantKey(t.memo || t.category),
        kind: refund ? 'refund' : 'normal',
        tags: t.tags ?? [],
        import_row: i + 1,
        dedupe_key: `legacy:${t.id}`,
        category_id: catId.get(`${t.type}|${t.category}`) ?? null,
        activity_id: t.eventId ? (actId.get(t.eventId) ?? null) : null,
      };
    });
  for (let i = 0; i < rows.length; i += 500) {
    await repo.commitImport(account.id, `예전 가계부 ${i / 500 + 1}`, 'legacy', rows.slice(i, i + 500), { source: 'legacy' });
  }
  if (data.settings) {
    const { warn, alert, lookback } = { ...ws.settings, ...data.settings };
    await repo.updateWorkspace(ws.id, { settings: { warn, alert, lookback } });
  }
  return { account, transactions: rows.length, activities: actId.size };
}
