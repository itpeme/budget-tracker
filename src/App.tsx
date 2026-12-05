import { useEffect, useState } from "react";
import type { HealthResponse } from "../shared/api";

type Tab = "home" | "transactions" | "inbox" | "reports" | "settings";

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "home", label: "홈", icon: "⌂" },
  { id: "transactions", label: "거래", icon: "≡" },
  { id: "inbox", label: "검토함", icon: "✓" },
  { id: "reports", label: "보고서", icon: "▤" },
  { id: "settings", label: "설정", icon: "⚙" },
];

// 설계서 §4: 초기 홈 화면 4개 카드
const HOME_CARDS = ["이번 달 공동 지출", "내 개인 지출", "계좌·카드별 잔액", "최근 거래 5건"];

function useHealth() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json() as Promise<HealthResponse>)
      .then(setHealth)
      .catch(() => setFailed(true));
  }, []);
  return { health, failed };
}

function StatusBadge() {
  const { health, failed } = useHealth();
  const text = failed
    ? "API 연결 실패"
    : !health
      ? "연결 확인 중…"
      : health.db !== "ok"
        ? "DB 연결 실패"
        : health.tables === 0
          ? "DB 연결됨 · 스키마 미적용"
          : `DB 연결됨 · 테이블 ${health.tables}개`;
  const tone = failed || health?.db === "error" ? "bg-red-100 text-red-700" : "bg-slate-100 text-slate-600";
  return <span className={`rounded-full px-2.5 py-1 text-xs ${tone}`}>{text}</span>;
}

function Home() {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {HOME_CARDS.map((title) => (
        <section key={title} className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
          <h2 className="text-sm font-medium text-slate-500">{title}</h2>
          <p className="tabular mt-2 text-2xl font-semibold text-slate-300">—</p>
          <p className="mt-1 text-xs text-slate-400">준비 중</p>
        </section>
      ))}
    </div>
  );
}

function Placeholder({ label }: { label: string }) {
  return (
    <div className="rounded-2xl bg-white p-8 text-center text-slate-400 shadow-sm ring-1 ring-slate-200">
      {label} 화면은 준비 중입니다.
    </div>
  );
}

export default function App() {
  const [tab, setTab] = useState<Tab>("home");
  const current = TABS.find((t) => t.id === tab)!;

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
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
          <div className="min-w-0">
            <div className="text-xs text-slate-400">가계부</div>
            <h1 className="truncate text-base font-semibold">가족 · {current.label}</h1>
          </div>
          <StatusBadge />
        </header>

        <main className="flex-1 overflow-y-auto p-4 pb-24 md:pb-6">
          {tab === "home" ? <Home /> : <Placeholder label={current.label} />}
        </main>

        {/* 거래 추가 빠른 버튼 */}
        <button
          aria-label="거래 추가"
          className="fixed right-5 bottom-20 flex h-14 w-14 items-center justify-center rounded-full bg-teal-700 text-3xl text-white shadow-lg md:bottom-8"
        >
          +
        </button>

        {/* 모바일: 하단 탭 */}
        <nav className="fixed inset-x-0 bottom-0 grid grid-cols-5 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex flex-col items-center gap-0.5 py-2 text-[11px] ${
                tab === t.id ? "font-semibold text-teal-700" : "text-slate-500"
              }`}
            >
              <span className="text-lg leading-none">{t.icon}</span>
              {t.label}
            </button>
          ))}
        </nav>
      </div>
    </div>
  );
}
