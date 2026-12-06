// 로그인 결과 안내·초대 토큰 읽기
import { describe, expect, it } from "vitest";
import { loginUrl, readAuthParams } from "../../src/lib/authModel";

describe("readAuthParams", () => {
  it("오류 코드는 한국어 안내로, 모르는 코드는 일반 문장으로", () => {
    expect(readAuthParams("?auth_error=no_account").notice).toMatchObject({ tone: "error", text: expect.stringMatching(/초대 링크/) });
    expect(readAuthParams("?auth_error=zzz").notice).toEqual({ tone: "error", text: "로그인하지 못했습니다. 다시 시도하세요." });
  });
  it("성공·참여 안내", () => {
    expect(readAuthParams("?joined=1").notice?.tone).toBe("ok");
    expect(readAuthParams("?auth_ok=linked").notice).toEqual({ tone: "ok", text: "로그인 수단을 연결했습니다." });
    expect(readAuthParams("?auth_ok=weird").notice).toBeNull();
    expect(readAuthParams("").notice).toBeNull();
  });
  it("초대 토큰은 형식이 맞을 때만", () => {
    const t = "aB3_-".repeat(9);
    expect(readAuthParams(`?invite=${t}`).invite).toBe(t);
    expect(readAuthParams("?invite=short").invite).toBeNull();
    expect(readAuthParams(`?invite=${encodeURIComponent("../../x" + "a".repeat(30))}`).invite).toBeNull();
  });
});

describe("loginUrl", () => {
  it("초대·연결 의도를 쿼리로 넘긴다", () => {
    expect(loginUrl("google")).toBe("/api/auth/login/google");
    expect(loginUrl("apple", { invite: "tok" })).toBe("/api/auth/login/apple?invite=tok");
    expect(loginUrl("google", { link: true })).toBe("/api/auth/login/google?intent=link");
  });
});
