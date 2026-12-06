// 로그인 전 화면: 로그인 버튼, 초대 링크 미리보기 / 로그인 후 초대 수락, 승인 대기.
import { useState } from "react";
import type { AuthProvider, AuthProvidersResponse, InvitePreview, MeResponse } from "../../shared/api";
import { Card, Loading } from "../components/ui";
import { PROVIDER_ORDER, loginUrl } from "../lib/authModel";
import { apiSend, failureText, useApi } from "../lib/api";

const STATUS_TEXT: Record<InvitePreview["status"], string> = {
  valid: "",
  expired: "만료된 초대 링크입니다(7일). 관리자에게 새 링크를 요청하세요.",
  used: "이미 사용한 초대 링크입니다. 이미 참여했다면 그때 쓴 계정으로 로그인하세요.",
  revoked: "관리자가 폐기한 초대 링크입니다.",
};

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex min-h-full max-w-sm flex-col justify-center gap-4 p-6">
      <div className="text-center text-2xl font-bold text-teal-700">가족 가계부</div>
      {children}
    </div>
  );
}

function InviteSummary({ invite }: { invite: string }) {
  const p = useApi<InvitePreview>(`/invitations/${invite}`);
  if (p.error) return <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">초대 링크를 찾을 수 없습니다. 주소를 다시 확인하세요.</p>;
  if (!p.data) return <Loading />;
  const d = p.data;
  return (
    <div className="rounded-xl bg-teal-50 p-3 text-sm text-teal-900 ring-1 ring-teal-100">
      <b>{d.invitedBy}</b>님이 <b>{d.ledgerName}</b> 장부에 초대했습니다.
      {d.status === "valid" ? (
        <div className="mt-1 text-xs text-teal-800/80">링크 만료: {new Date(d.expiresAt).toLocaleString("ko-KR")} · 참여 후 관리자가 승인하면 장부가 열립니다.</div>
      ) : (
        <div className="mt-1 text-xs font-medium text-rose-700">{STATUS_TEXT[d.status]}</div>
      )}
    </div>
  );
}

const BTN = "flex items-center justify-center gap-2 rounded-xl py-3 text-sm font-semibold ring-1";
// 카카오 버튼은 카카오 디자인 가이드 색(#FEE500 바탕, 검은 글자)
const BUTTON: Record<AuthProvider, { label: string; className: string }> = {
  kakao: { label: "카카오로 계속", className: "bg-[#FEE500] text-black/85 ring-[#FEE500] hover:brightness-95" },
  google: { label: "Google로 계속", className: "bg-white text-slate-800 ring-slate-300 hover:bg-slate-50" },
  apple: { label: "Apple로 계속", className: "bg-black text-white ring-black hover:bg-slate-800" },
};

export function Login({ invite }: { invite: string | null }) {
  const providers = useApi<AuthProvidersResponse>("/auth/providers");
  const any = providers.data && PROVIDER_ORDER.some((p) => providers.data![p]);
  return (
    <Frame>
      {invite && <InviteSummary invite={invite} />}
      <Card title={invite ? "참여할 계정으로 로그인" : "로그인"}>
        {!providers.data ? <Loading /> : (
          <div className="flex flex-col gap-2">
            {PROVIDER_ORDER.filter((p) => providers.data![p]).map((p) => (
              <a key={p} href={loginUrl(p, { invite })} className={`${BTN} ${BUTTON[p].className}`}>{BUTTON[p].label}</a>
            ))}
            {!any && (
              <div className="text-sm text-slate-600">
                <p>설정된 로그인 수단이 없습니다. 서버에 카카오 또는 Google 로그인 비밀 값을 넣어야 합니다.</p>
                {["localhost", "127.0.0.1"].includes(location.hostname) && <p className="mt-2 text-xs text-slate-400">
                  로컬 개발: <code className="rounded bg-slate-100 px-1">.dev.vars</code>에 <code className="rounded bg-slate-100 px-1">DEV_AUTH_USER_ID=&lt;users.id&gt;</code>를
                  넣으면 localhost에서 로그인 없이 쓸 수 있습니다.
                </p>}
              </div>
            )}
            {any && <p className="mt-1 text-xs text-slate-400">
              {invite
                ? "처음이면 이 계정으로 사용자가 만들어집니다. 다른 로그인 수단은 나중에 설정에서 연결하세요."
                : "새로 쓰려면 장부 관리자에게 초대 링크를 받으세요. 같은 사람이어도 카카오·Google 계정은 자동으로 합쳐지지 않습니다."}
            </p>}
          </div>
        )}
      </Card>
    </Frame>
  );
}

async function logout() {
  try {
    await apiSend("POST", "/auth/logout", {});
  } finally {
    location.assign("/");
  }
}

export function LogoutButton({ className = "" }: { className?: string }) {
  return <button onClick={() => void logout()} className={`rounded-lg px-3 py-1.5 text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50 ${className}`}>로그아웃</button>;
}

/** 로그인한 사용자가 초대 링크를 열었을 때 */
export function AcceptInvite({ me, invite, onDone }: { me: MeResponse; invite: string; onDone: (msg: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const accept = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await apiSend("POST", `/invitations/${invite}/accept`, {});
      onDone("참여 요청을 보냈습니다. 관리자가 승인하면 장부가 열립니다.");
    } catch (e) {
      setMessage(failureText(e));
      setBusy(false);
    }
  };
  return (
    <Frame>
      <InviteSummary invite={invite} />
      <Card title="참여 요청">
        <p className="text-sm text-slate-600"><b>{me.user.displayName}</b>(으)로 로그인되어 있습니다. 이 사용자로 참여할까요?</p>
        <div className="mt-3 flex gap-2">
          <button disabled={busy} onClick={() => void accept()} className="flex-1 rounded-xl bg-teal-700 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
            {busy ? "보내는 중…" : "이 사용자로 참여"}
          </button>
          <button onClick={() => onDone(null)} className="rounded-xl px-4 text-sm text-slate-600 ring-1 ring-slate-200">나중에</button>
        </div>
        <p className="mt-2 text-xs text-slate-400">다른 사람의 초대라면 로그아웃한 뒤 그 사람의 계정으로 링크를 다시 여세요.</p>
        {message && <div role="alert" className="mt-2 rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{message}</div>}
      </Card>
    </Frame>
  );
}

/** 활성 장부가 없을 때: 승인 대기 또는 참여 장부 없음 */
export function NoLedger({ me, onReload }: { me: MeResponse; onReload: () => void }) {
  return (
    <Frame>
      <Card title={me.pending.length ? "승인을 기다리는 중" : "참여 중인 장부가 없습니다"}>
        {me.pending.length ? (
          <>
            <ul className="mb-2 text-sm">
              {me.pending.map((p) => <li key={p.ledgerId} className="py-0.5 font-medium">{p.name}</li>)}
            </ul>
            <p className="text-sm text-slate-600">장부 관리자가 참여를 승인하면 열립니다. 관리자에게 알려 주세요.</p>
          </>
        ) : (
          <p className="text-sm text-slate-600">장부 관리자에게 초대 링크를 받아 여세요.</p>
        )}
        <div className="mt-3 flex items-center gap-2">
          <button onClick={onReload} className="rounded-lg bg-teal-700 px-3 py-1.5 text-sm font-semibold text-white">다시 확인</button>
          <span className="flex-1 truncate text-right text-xs text-slate-400">{me.user.displayName}</span>
          {!me.devAuth && <LogoutButton className="text-sm" />}
        </div>
      </Card>
    </Frame>
  );
}
