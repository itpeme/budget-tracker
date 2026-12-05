// Worker(API)와 React가 함께 쓰는 응답 타입.

export interface HealthResponse {
  ok: boolean;
  /** D1 연결 여부 */
  db: "ok" | "error";
  /** 사용자 테이블 수(스키마 적용 전이면 0, v1.0 스키마 적용 후 32) */
  tables: number;
}
