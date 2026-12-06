import { useCallback, useEffect, useState } from "react";
import type { ApiError } from "../../shared/api";

/** API 오류(HTTP 상태 + 오류 코드) */
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiError["error"] | "internal" | "network",
    /** 서버가 준 한국어 설명(입력 오류·장부 규칙 거절) */
    readonly detail?: string,
  ) {
    super(detail ?? `${status} ${code}`);
  }
}

async function failure(res: Response): Promise<ApiFailure> {
  const body = (await res.json().catch(() => ({}))) as Partial<ApiError>;
  return new ApiFailure(res.status, (body.error as ApiError["error"]) ?? "internal", body.message);
}

/** 쓰기 요청(POST/PUT/DELETE). 실패하면 ApiFailure(detail에 사유) */
export async function apiSend<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiFailure(0, "network", "서버에 연결하지 못했습니다.");
  }
  if (!res.ok) throw await failure(res);
  return (res.status === 204 ? null : await res.json()) as T;
}

/** 사용자에게 보여 줄 오류 문장 */
export function failureText(e: unknown): string {
  if (e instanceof ApiFailure) {
    if (e.detail) return e.detail;
    if (e.code === "network") return "서버에 연결하지 못했습니다.";
    if (e.status === 404) return "찾을 수 없거나 권한이 없습니다.";
    if (e.status === 403) return "권한이 없습니다.";
  }
  return "처리하지 못했습니다. 잠시 후 다시 시도하세요.";
}

export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { signal, headers: { Accept: "application/json" } });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiFailure(0, "network");
  }
  if (!res.ok) throw await failure(res);
  return (await res.json()) as T;
}

export interface ApiState<T> {
  data: T | null;
  error: ApiFailure | null;
  loading: boolean;
  reload: () => void;
}

/** path나 version이 바뀌면 다시 읽는다. null이면 요청하지 않는다. 늦게 도착한 이전 응답은 버린다. */
export function useApi<T>(path: string | null, version = 0): ApiState<T> {
  const [state, setState] = useState<{ data: T | null; error: ApiFailure | null; loading: boolean }>({
    data: null,
    error: null,
    loading: path !== null,
  });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (path === null) return;
    const ctl = new AbortController();
    setState((s) => ({ ...s, error: null, loading: true }));
    apiGet<T>(path, ctl.signal)
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((e: unknown) => {
        if ((e as Error).name === "AbortError") return;
        setState({ data: null, error: e instanceof ApiFailure ? e : new ApiFailure(0, "network"), loading: false });
      });
    return () => ctl.abort();
  }, [path, nonce, version]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}
