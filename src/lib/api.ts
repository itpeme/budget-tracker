import { useCallback, useEffect, useState } from "react";
import type { ApiError } from "../../shared/api";

/** API 오류(HTTP 상태 + 오류 코드) */
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiError["error"] | "internal" | "network",
  ) {
    super(`${status} ${code}`);
  }
}

export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { signal, headers: { Accept: "application/json" } });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiFailure(0, "network");
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as Partial<ApiError>;
    throw new ApiFailure(res.status, (body.error as ApiError["error"]) ?? "internal");
  }
  return (await res.json()) as T;
}

export interface ApiState<T> {
  data: T | null;
  error: ApiFailure | null;
  loading: boolean;
  reload: () => void;
}

/** path가 바뀌면 다시 읽는다. null이면 요청하지 않는다. 늦게 도착한 이전 응답은 버린다. */
export function useApi<T>(path: string | null): ApiState<T> {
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
  }, [path, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}
