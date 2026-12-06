import { type ReactNode, useCallback, useEffect, useState } from "react";
import type { EntryDetail, MeResponse, RecurringRunResult } from "../shared/api";
import { ErrorBox, Loading, Pill } from "./components/ui";
import { apiSend, useApi } from "./lib/api";
import { type Notice, readAuthParams } from "./lib/authModel";
import { thisMonth } from "./lib/format";
import { EntryForm } from "./screens/EntryForm";
import { EntrySheet } from "./screens/EntrySheet";
import { Home } from "./screens/Home";
import { Inbox } from "./screens/Inbox";
import { Recurring } from "./screens/Recurring";
import { AcceptInvite, Login, NoLedger } from "./screens/Login";
import { Reports } from "./screens/Reports";
import { Settings } from "./screens/Settings";
import { Transactions } from "./screens/Transactions";

type Tab = "home" | "transactions" | "inbox" | "recurring" | "reports" | "settings";

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "home", label: "홈", icon: "⌂" },
  { id: "transactions", label: "거래", icon: "≡" },
  { id: "inbox", label: "검토함", icon: "✓" },
  { id: "recurring", label: "고정거래", icon: "↻" },
  { id: "reports", label: "보고서", icon: "▤" },
  { id: "settings", label: "설정", icon: "⚙" },
];

const LEDGER_KEY = "ledgerId";

/** 읽은 뒤 쿼리는 지우고 #탭은 남긴다(새로고침해도 같은 안내가 다시 뜨지 않게, 초대 토큰이 기록에 남지 않게) */
function stripAuthParams() {
  if (location.search) history.replaceState(null, "", location.pathname + location.hash);
}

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
  // 로그인 결과·초대 토큰은 처음 한 번 읽고 주소에서 지운다
  const [auth] = useState(() => readAuthParams(location.search));
  const [invite, setInvite] = useState(auth.invite);
  const [notice, setNotice] = useState<Notice | null>(auth.notice);
  const closeNotice = useCallback(() => setNotice(null), []);
  useEffect(stripAuthParams, []);

  let body: ReactNode;
  if (me.error?.status === 401) body = <Login invite={invite} />;
  else if (me.error)
    body = (
      <div className="p-6">
        <ErrorBox error={me.error} onRetry={me.reload} />
      </div>
    );
  else if (!me.data) body = <Loading />;
  else if (invite)
    body = <AcceptInvite me={me.data} invite={invite} onDone={(msg) => { setInvite(null); if (msg) setNotice({ tone: "ok", text: msg }); me.reload(); }} />;
  else if (me.data.ledgers.length === 0) body = <NoLedger me={me.data} onReload={me.reload} />;
  else body = <Shell me={me.data} onMeChanged={me.reload} />;
  return (
    <>
      {body}
      {notice && <NoticeBar notice={notice} onClose={closeNotice} />}
    </>
  );
}

function NoticeBar({ notice, onClose }: { notice: Notice; onClose: () => void }) {
  useEffect(() => {
    if (notice.tone !== "ok") return;
    const t = setTimeout(onClose, 4000);
    return () => clearTimeout(t);
  }, [notice, onClose]);
  return (
    <div role={notice.tone === "error" ? "alert" : "status"}
      className={`fixed inset-x-3 top-3 z-50 mx-auto flex max-w-md items-start gap-2 rounded-xl px-4 py-3 text-sm shadow-lg ${
        notice.tone === "error" ? "bg-rose-50 text-rose-800 ring-1 ring-rose-200" : "bg-slate-900/90 text-white"}`}>
      <span className="flex-1">{notice.text}</span>
      <button aria-label="닫기" onClick={onClose} className="opacity-60 hover:opacity-100">✕</button>
    </div>
  );
}

function Shell({ me, onMeChanged }: { me: MeResponse; onMeChanged: () => void }) {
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

  // 장부를 열 때 때가 된 고정거래 회차의 초안을 만든다(서버가 같은 회차를 두 번 만들지 않는다)
  useEffect(() => {
    let gone = false;
    apiSend<RecurringRunResult>("POST", `/ledgers/${ledgerId}/recurring/run`, {})
      .then((r) => { if (!gone && r.created > 0) changed(`고정거래 초안 ${r.created}건을 만들었습니다. 검토함에서 확정하세요.`); })
      .catch(() => { /* 다음에 다시 시도 */ });
    return () => { gone = true; };
  }, [ledgerId, changed]);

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
          {tab === "recurring" && <Recurring key={ledgerId} ledger={ledger} version={version} onChanged={changed} />}
          {tab === "reports" && (
            <Reports key={ledgerId} ledgerId={ledgerId} version={version} isAdmin={ledger.role === "ADMIN"}
              onGoSettings={() => setTab("settings")} onGoInbox={() => setTab("inbox")} />
          )}
          {tab === "settings" && <Settings me={me} ledger={ledger} version={version} onChanged={changed} onMeChanged={onMeChanged} onGoInbox={() => setTab("inbox")} onGoRecurring={() => setTab("recurring")} />}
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
          {TABS.filter((t) => t.id !== "recurring").map((t) => (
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
