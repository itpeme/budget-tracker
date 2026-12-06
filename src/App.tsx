import { type ReactNode, useCallback, useEffect, useState } from "react";
import type { EntryDetail, HealthResponse, MeResponse } from "../shared/api";
import { Card, ErrorBox, Loading, Pill } from "./components/ui";
import { useApi } from "./lib/api";
import { thisMonth } from "./lib/format";
import { EntryForm } from "./screens/EntryForm";
import { EntrySheet } from "./screens/EntrySheet";
import { Home } from "./screens/Home";
import { Inbox } from "./screens/Inbox";
import { Transactions } from "./screens/Transactions";

type Tab = "home" | "transactions" | "inbox" | "reports" | "settings";

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "home", label: "홈", icon: "⌂" },
  { id: "transactions", label: "거래", icon: "≡" },
  { id: "inbox", label: "검토함", icon: "✓" },
  { id: "reports", label: "보고서", icon: "▤" },
  { id: "settings", label: "설정", icon: "⚙" },
];

const LEDGER_KEY = "ledgerId";

/** 주소 끝 #탭 으로 현재 탭을 기억한다(새로고침·뒤로가기 유지) */
function useHashTab(): [Tab, (t: Tab) => void] {
  const read = () => {
    const h = location.hash.slice(1) as Tab;
    return TABS.some((t) => t.id === h) ? h : "home";
  };
  const [tab, setTab] = useState<Tab>(read);
  useEffect(() => {
    const on = () => setTab(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [tab, (t) => (location.hash = t)];
}

export default function App() {
  const me = useApi<MeResponse>("/me");

  if (me.error?.status === 401) return <Unauthenticated />;
  if (me.error)
    return (
      <div className="p-6">
        <ErrorBox error={me.error} onRetry={me.reload} />
      </div>
    );
  if (!me.data) return <Loading />;
  if (me.data.ledgers.length === 0) return <Centered>참여 중인 장부가 없습니다.</Centered>;
  return <Shell me={me.data} />;
}

function Shell({ me }: { me: MeResponse }) {
  const [tab, setTab] = useHashTab();
  const [ledgerId, setLedgerId] = useState(() => {
    const saved = localStorage.getItem(LEDGER_KEY);
    return me.ledgers.some((l) => l.id === saved) ? saved! : me.ledgers[0]!.id;
  });
  const [month, setMonth] = useState(thisMonth);
  const [entryId, setEntryId] = useState<string | null>(null);
  const closeEntry = useCallback(() => setEntryId(null), []);
  const [adding, setAdding] = useState(false);
  const closeForm = useCallback(() => setAdding(false), []);
  // 고치는 중인 초안(닫거나 저장하면 상세 패널을 다시 연다)
  const [editing, setEditing] = useState<EntryDetail | null>(null);
  // 쓰기 후 화면들이 다시 읽도록 올리는 번호
  const [version, setVersion] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2500);
    return () => clearTimeout(t);
  }, [toast]);
  const changed = useCallback((msg: string) => {
    setVersion((v) => v + 1);
    setToast(msg);
  }, []);

  const ledger = me.ledgers.find((l) => l.id === ledgerId)!;
  const current = TABS.find((t) => t.id === tab)!;

  const chooseLedger = (id: string) => {
    localStorage.setItem(LEDGER_KEY, id);
    setLedgerId(id);
    setEntryId(null);
    setEditing(null);
  };

  return (
    <div className="flex h-full">
      {/* PC: 왼쪽 메뉴 */}
      <nav className="hidden w-52 shrink-0 flex-col gap-1 border-r border-slate-200 bg-white p-3 md:flex">
        <div className="px-3 py-2 text-lg font-bold text-teal-700">가족 가계부</div>
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`flex items-center gap-3 rounded-lg px-3 py-2 text-left text-sm ${
              tab === t.id ? "bg-teal-50 font-semibold text-teal-700" : "text-slate-600 hover:bg-slate-50"
            }`}
          >
            <span className="w-4 text-center">{t.icon}</span>
            {t.label}
          </button>
        ))}
        <div className="mt-auto px-3 text-xs text-slate-400">{me.user.displayName}</div>
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2.5 pt-[max(0.625rem,env(safe-area-inset-top))]">
          <div className="flex min-w-0 items-center gap-2">
            {me.ledgers.length > 1 ? (
              <select
                aria-label="장부 선택"
                value={ledgerId}
                onChange={(e) => chooseLedger(e.target.value)}
                className="max-w-44 truncate rounded-lg border border-slate-200 bg-white py-1 pr-7 pl-2 text-sm font-semibold"
              >
                {me.ledgers.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="font-semibold">{ledger.name}</span>
            )}
            <h1 className="truncate text-base text-slate-500">{current.label}</h1>
          </div>
          {me.devAuth && <Pill tone="bg-amber-100 text-amber-800">로컬 개발 모드</Pill>}
        </header>

        <main className="flex-1 overflow-y-auto p-4 pb-24 md:pb-6">
          {tab === "home" && (
            <Home
              key={ledgerId}
              ledgerId={ledgerId}
              version={version}
              month={month}
              onMonth={setMonth}
              onOpenEntry={setEntryId}
              onGoInbox={() => setTab("inbox")}
              onGoTransactions={() => setTab("transactions")}
            />
          )}
          {tab === "transactions" && <Transactions key={ledgerId} ledgerId={ledgerId} version={version} month={month} onMonth={setMonth} onOpenEntry={setEntryId} />}
          {tab === "inbox" && <Inbox key={ledgerId} ledgerId={ledgerId} version={version} onOpenEntry={setEntryId} />}
          {tab === "reports" && <Centered>보고서 화면은 준비 중입니다.</Centered>}
          {tab === "settings" && <Settings me={me} />}
        </main>

        {/* 거래 추가 빠른 버튼 */}
        <button
          aria-label="거래 추가"
          onClick={() => setAdding(true)}
          className="fixed right-5 bottom-20 z-10 flex h-14 w-14 items-center justify-center rounded-full bg-teal-700 text-3xl text-white shadow-lg hover:bg-teal-800 md:bottom-8"
        >
          +
        </button>

        {/* 모바일: 하단 탭 */}
        <nav className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex flex-col items-center gap-0.5 py-2 text-[11px] ${tab === t.id ? "font-semibold text-teal-700" : "text-slate-500"}`}
            >
              <span className="text-lg leading-none">{t.icon}</span>
              {t.label}
            </button>
          ))}
        </nav>
      </div>

      {entryId && (
        <EntrySheet key={entryId} ledgerId={ledgerId} entryId={entryId} isAdmin={ledger.role === "ADMIN"}
          onClose={closeEntry} onChanged={changed} onOpenEntry={setEntryId}
          onEdit={(e) => { setEntryId(null); setEditing(e); }} />
      )}
      {editing && (
        <EntryForm key={editing.id} ledgerId={ledgerId} entry={editing}
          onClose={() => { setEntryId(editing.id); setEditing(null); }}
          onSaved={(r) => {
            setEditing(null);
            setEntryId(r.id);
            changed(r.status === "POSTED" ? "고쳐서 확정했습니다." : "초안을 고쳤습니다.");
          }} />
      )}
      {adding && (
        <EntryForm key={ledgerId} ledgerId={ledgerId} onClose={closeForm}
          onSaved={(r) => {
            setAdding(false);
            changed(r.status === "POSTED" ? "확정했습니다." : "초안으로 저장했습니다.");
          }} />
      )}
      {toast && (
        <div role="status" className="fixed inset-x-0 top-16 z-40 mx-auto w-fit rounded-full bg-slate-900/90 px-4 py-2 text-sm text-white shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="mx-auto max-w-md p-8 text-center text-sm text-slate-500">{children}</div>;
}

function Unauthenticated() {
  return (
    <div className="mx-auto max-w-lg p-6">
      <Card title="로그인이 필요합니다">
        <p className="text-sm text-slate-600">
          아직 Google/Apple 로그인이 없습니다. 로컬에서 쓰려면 프로젝트 폴더의 <code className="rounded bg-slate-100 px-1">.dev.vars</code>에 개발용
          사용자 ID를 넣고 개발 서버를 다시 시작하세요.
        </p>
        <pre className="mt-3 overflow-x-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">DEV_AUTH_USER_ID=&lt;users.id&gt;</pre>
        <p className="mt-2 text-xs text-slate-400">이 값은 localhost로 접속할 때만 인정됩니다.</p>
      </Card>
    </div>
  );
}

function Settings({ me }: { me: MeResponse }) {
  const health = useApi<HealthResponse>("/health");
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-3 text-sm">
      <Card title="사용자">
        <div className="font-medium">{me.user.displayName}</div>
        {me.devAuth && <p className="mt-1 text-xs text-amber-700">로그인 없이 로컬 개발용 사용자로 접속 중입니다.</p>}
      </Card>
      <Card title="참여 장부">
        {me.ledgers.map((l) => (
          <div key={l.id} className="flex items-center justify-between py-1">
            <span>{l.name}</span>
            <span className="flex gap-1">
              <Pill>{l.kind === "SHARED" ? "공동" : "개인"}</Pill>
              <Pill>{l.role === "ADMIN" ? "관리자" : "구성원"}</Pill>
            </span>
          </div>
        ))}
      </Card>
      <Card title="서버 상태">
        {health.data ? (
          <span>
            DB {health.data.db === "ok" ? "연결됨" : "오류"} · 테이블 {health.data.tables}개
          </span>
        ) : health.error ? (
          <span className="text-rose-600">API 연결 실패</span>
        ) : (
          <span className="text-slate-400">확인 중…</span>
        )}
      </Card>
    </div>
  );
}
