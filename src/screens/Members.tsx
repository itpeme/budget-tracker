// 설정: 내 로그인 수단(연결·해제·로그아웃), 장부 구성원·초대(관리자는 승인·내보내기·역할·초대 링크).
import { useState } from "react";
import type { AuthProvider, AuthProvidersResponse, InviteCreated, LedgerSummary, MeResponse, MemberAction, MemberRow, MembersResponse } from "../../shared/api";
import { Card, ErrorBox, Loading, Pill } from "../components/ui";
import { PROVIDER_LABEL, PROVIDER_ORDER, loginUrl } from "../lib/authModel";
import { apiSend, failureText, useApi } from "../lib/api";
import { LogoutButton } from "./Login";

const btn = "rounded-lg px-2.5 py-1 text-xs ring-1 ring-slate-200 hover:bg-slate-50 disabled:opacity-50";

export function AccountCard({ me, onChanged }: { me: MeResponse; onChanged: (msg: string) => void }) {
  const providers = useApi<AuthProvidersResponse>("/auth/providers");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const linked = new Map(me.identities.map((i) => [i.provider, i.linkedAt]));
  const unlink = async (p: AuthProvider) => {
    if (!confirm(`${PROVIDER_LABEL[p]} 로그인 연결을 해제할까요?`)) return;
    setBusy(true);
    setMessage(null);
    try {
      await apiSend("DELETE", `/auth/identities/${p}`);
      onChanged(`${PROVIDER_LABEL[p]} 연결을 해제했습니다.`);
    } catch (e) {
      setMessage(failureText(e));
    }
    setBusy(false);
  };
  return (
    <Card title="내 계정" extra={!me.devAuth && <LogoutButton className="text-xs" />}>
      <div className="font-medium">{me.user.displayName}</div>
      {me.user.email && <div className="text-xs text-slate-400">{me.user.email}</div>}
      {me.devAuth && <p className="mt-1 text-xs text-amber-700">로그인 없이 로컬 개발용 사용자로 접속 중입니다. 아래에서 로그인 수단을 연결하면 실제 로그인 세션이 만들어집니다.</p>}
      <ul className="mt-2 divide-y divide-slate-100">
        {PROVIDER_ORDER.filter((p) => linked.has(p) || providers.data?.[p]).map((p) => {
          const at = linked.get(p);
          return (
            <li key={p} className="flex items-center justify-between py-1.5">
              <span>
                {PROVIDER_LABEL[p]}
                {at && <span className="ml-2 text-xs text-slate-400">{at.slice(0, 10)} 연결</span>}
              </span>
              {at ? (
                <button disabled={busy || me.identities.length < 2} title={me.identities.length < 2 ? "마지막 로그인 수단은 해제할 수 없습니다" : undefined}
                  onClick={() => void unlink(p)} className={btn}>해제</button>
              ) : (
                <a href={loginUrl(p, { link: true })} className={`${btn} text-teal-700`}>연결</a>
              )}
            </li>
          );
        })}
      </ul>
      {providers.data && !PROVIDER_ORDER.some((p) => linked.has(p) || providers.data![p]) && (
        <p className="text-xs text-slate-400">서버에 설정된 로그인 수단이 없습니다.</p>
      )}
      <p className="mt-1 text-xs text-slate-400">두 수단을 연결해 두면 하나를 잃어도 로그인할 수 있습니다. 같은 사람이어도 자동으로 합치지 않습니다.</p>
      {message && <div role="alert" className="mt-2 rounded-xl bg-rose-50 p-3 text-rose-700">{message}</div>}
    </Card>
  );
}

const STATUS: Record<MemberRow["status"], [string, string]> = {
  PENDING: ["승인 대기", "bg-amber-100 text-amber-800"],
  ACTIVE: ["", ""],
  REJECTED: ["거절", "bg-slate-100 text-slate-500"],
  REMOVED: ["내보냄", "bg-slate-100 text-slate-500"],
};
const INVITE_STATUS = { valid: "사용 가능", used: "사용됨", expired: "만료", revoked: "폐기" } as const;

export function MembersCard({ ledger, version, onChanged }: { ledger: LedgerSummary; version: number; onChanged: (msg: string) => void }) {
  const base = `/ledgers/${ledger.id}`;
  const { data, error, reload } = useApi<MembersResponse>(`${base}/members`, version);
  const isAdmin = ledger.role === "ADMIN";
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [created, setCreated] = useState<InviteCreated | null>(null);
  const [memo, setMemo] = useState("");
  const [copied, setCopied] = useState(false);

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      onChanged(done);
      reload();
    } catch (e) {
      setMessage(failureText(e));
    }
    setBusy(false);
  };
  const member = (m: MemberRow, action: MemberAction, done: string, ask?: string) => {
    if (ask && !confirm(ask)) return;
    void act(() => apiSend("POST", `${base}/members/${m.id}`, { action }), done);
  };
  const createInvite = () => void act(async () => {
    setCopied(false);
    setCreated(await apiSend<InviteCreated>("POST", `${base}/invitations`, { invitedEmail: memo }));
    setMemo("");
  }, "초대 링크를 만들었습니다.");
  const copy = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.url);
      setCopied(true);
    } catch { /* 복사가 막힌 브라우저: 입력란에서 직접 복사 */ }
  };

  const admins = data?.members.filter((m) => m.status === "ACTIVE" && m.role === "ADMIN").length ?? 0;
  return (
    <Card title={`구성원 · ${ledger.name}`}>
      {error ? <ErrorBox error={error} onRetry={reload} /> : !data ? <Loading /> : (
        <div className="flex flex-col gap-3">
          <ul className="divide-y divide-slate-100">
            {data.members.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5">
                <span className="font-medium">{m.name}{m.isMe && <span className="ml-1 text-xs text-slate-400">(나)</span>}</span>
                {m.role === "ADMIN" && <Pill tone="bg-teal-50 text-teal-700">관리자</Pill>}
                {m.status !== "ACTIVE" && <Pill tone={STATUS[m.status][1]}>{STATUS[m.status][0]}</Pill>}
                {m.email && <span className="text-xs text-slate-400">{m.email}</span>}
                {isAdmin && (
                  <span className="ml-auto flex gap-1">
                    {m.status === "PENDING" && (
                      <>
                        <button disabled={busy} onClick={() => member(m, "approve", `${m.name}님을 승인했습니다.`)} className={`${btn} bg-teal-700 text-white ring-teal-700 hover:bg-teal-800`}>승인</button>
                        <button disabled={busy} onClick={() => member(m, "reject", `${m.name}님의 참여를 거절했습니다.`, `${m.name}님의 참여 요청을 거절할까요?`)} className={btn}>거절</button>
                      </>
                    )}
                    {m.status === "ACTIVE" && !m.isMe && (
                      <>
                        {m.role === "MEMBER"
                          ? <button disabled={busy} onClick={() => member(m, "make_admin", `${m.name}님을 관리자로 지정했습니다.`, `${m.name}님을 관리자로 지정할까요? 관리자는 마감·구성원 관리를 할 수 있습니다.`)} className={btn}>관리자로</button>
                          : <button disabled={busy} onClick={() => member(m, "make_member", `${m.name}님을 일반 구성원으로 바꿨습니다.`)} className={btn}>구성원으로</button>}
                        <button disabled={busy} onClick={() => member(m, "remove", `${m.name}님을 내보냈습니다.`, `${m.name}님을 장부에서 내보낼까요? 기록은 남지만 더 이상 장부를 볼 수 없습니다.`)} className={`${btn} text-rose-600`}>내보내기</button>
                      </>
                    )}
                    {m.status === "ACTIVE" && m.isMe && m.role === "ADMIN" && admins > 1 && (
                      <button disabled={busy} onClick={() => member(m, "make_member", "일반 구성원이 되었습니다.", "관리자 권한을 내려놓을까요? 다른 관리자가 있어야 합니다.")} className={btn}>관리자 내려놓기</button>
                    )}
                  </span>
                )}
              </li>
            ))}
          </ul>

          {isAdmin && ledger.kind === "SHARED" && (
            <div className="flex flex-col gap-2 border-t border-slate-100 pt-3">
              <div className="flex gap-2">
                <input value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={100} placeholder="받는 사람 메모(선택)" aria-label="받는 사람 메모"
                  className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2 py-1" />
                <button disabled={busy} onClick={createInvite} className="rounded-lg bg-teal-700 px-3 py-1.5 font-semibold text-white disabled:opacity-50">초대 링크 만들기</button>
              </div>
              {created && (
                <div className="flex flex-col gap-1 rounded-xl bg-teal-50 p-3 ring-1 ring-teal-100">
                  <div className="flex gap-2">
                    <input readOnly value={created.url} onFocus={(e) => e.target.select()} aria-label="초대 링크" className="min-w-0 flex-1 rounded-lg border border-teal-200 bg-white px-2 py-1 text-xs" />
                    <button onClick={() => void copy()} className="rounded-lg bg-white px-3 text-xs text-teal-700 ring-1 ring-teal-200">{copied ? "복사됨" : "복사"}</button>
                  </div>
                  <p className="text-xs text-teal-900/80">
                    한 사람이 한 번만 쓸 수 있고 {new Date(created.expiresAt).toLocaleString("ko-KR")}에 만료됩니다. 이 링크는 지금만 보입니다. 받은 사람이 로그인하면 여기서 승인하세요.
                  </p>
                </div>
              )}
              {data.invitations.length > 0 && (
                <details className="text-xs">
                  <summary className="cursor-pointer text-slate-500">보낸 초대 {data.invitations.length}개</summary>
                  <ul className="mt-1 divide-y divide-slate-100">
                    {data.invitations.map((i) => (
                      <li key={i.id} className="flex items-center gap-2 py-1">
                        <span className="tabular text-slate-400">{i.createdAt.slice(0, 10)}</span>
                        <span className="min-w-0 flex-1 truncate">{i.invitedEmail ?? "(메모 없음)"}{i.consumedBy && ` → ${i.consumedBy}`}</span>
                        <Pill>{INVITE_STATUS[i.status]}</Pill>
                        {i.status === "valid" && (
                          <button disabled={busy} onClick={() => void act(() => apiSend("POST", `${base}/invitations/${i.id}/revoke`, {}), "초대 링크를 폐기했습니다.")} className={btn}>폐기</button>
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
          {message && <div role="alert" className="rounded-xl bg-rose-50 p-3 text-rose-700">{message}</div>}
        </div>
      )}
    </Card>
  );
}
