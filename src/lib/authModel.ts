import type { AuthProvider } from "../../shared/api";

// 로그인 결과(서버가 /?auth_error=… 로 돌려보낸 값)를 한국어 안내로 바꾸고, 주소에서 지운다.

export type Notice = { tone: "ok" | "error"; text: string };

const ERRORS: Record<string, string> = {
  no_account: "이 계정으로 만든 사용자가 없습니다. 장부 관리자에게 받은 초대 링크로 먼저 들어오세요. 이미 쓰고 있다면 설정에서 연결한 로그인 수단으로 로그인하세요.",
  state: "로그인 요청이 만료되었거나 올바르지 않습니다. 다시 시도하세요.",
  cancelled: "로그인을 취소했습니다.",
  verify: "로그인 정보를 확인하지 못했습니다. 다시 시도하세요.",
  not_configured: "이 로그인 수단은 아직 설정되지 않았습니다.",
  disabled: "사용이 중지된 사용자입니다.",
  link_needs_login: "로그인 수단 연결은 로그인한 뒤 설정에서 할 수 있습니다.",
  identity_in_use: "그 계정은 이미 다른 사용자에게 연결되어 있습니다(같은 사람이어도 자동으로 합치지 않습니다).",
  provider_already_linked: "같은 종류의 로그인 수단이 이미 연결되어 있습니다. 먼저 해제하세요.",
  invite_invalid: "초대 링크를 찾을 수 없습니다.",
  invite_used: "이미 사용한 초대 링크입니다. 관리자에게 새 링크를 요청하세요.",
  invite_expired: "만료된 초대 링크입니다(7일). 관리자에게 새 링크를 요청하세요.",
  invite_revoked: "관리자가 폐기한 초대 링크입니다.",
  already_member: "이미 이 장부의 구성원이거나 참여 요청을 보냈습니다.",
  claim_invalid: "연결 링크가 만료되었거나 이미 사용되었습니다(15분, 1회용).",
};

const OKS: Record<string, string> = {
  login: "로그인했습니다.",
  linked: "로그인 수단을 연결했습니다.",
  already_linked: "이미 연결된 로그인 수단입니다.",
  claimed: "로그인했습니다. 아래에서 카카오 또는 Google 계정을 연결해 두세요.",
};

export interface AuthParams {
  invite: string | null;
  notice: Notice | null;
}

/** 주소의 로그인 관련 쿼리를 읽는다 */
export function readAuthParams(search: string): AuthParams {
  const q = new URLSearchParams(search);
  const err = q.get("auth_error"), ok = q.get("auth_ok");
  let notice: Notice | null = null;
  if (err) notice = { tone: "error", text: ERRORS[err] ?? "로그인하지 못했습니다. 다시 시도하세요." };
  else if (q.get("joined")) notice = { tone: "ok", text: "참여 요청을 보냈습니다. 관리자가 승인하면 장부가 열립니다." };
  else if (ok && OKS[ok]) notice = { tone: "ok", text: OKS[ok] };
  const invite = q.get("invite");
  return { invite: invite && /^[A-Za-z0-9_-]{20,100}$/.test(invite) ? invite : null, notice };
}

export const loginUrl = (provider: AuthProvider, o: { invite?: string | null; link?: boolean } = {}) => {
  const q = new URLSearchParams();
  if (o.invite) q.set("invite", o.invite);
  if (o.link) q.set("intent", "link");
  const s = q.toString();
  return `/api/auth/login/${provider}${s ? `?${s}` : ""}`;
};

export const PROVIDER_LABEL: Record<AuthProvider, string> = { kakao: "카카오", google: "Google", apple: "Apple" };
/** 화면에 보이는 순서 */
export const PROVIDER_ORDER: AuthProvider[] = ["kakao", "google", "apple"];
