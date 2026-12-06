// 보고서용 SVG 차트 두 가지: 수입·지출 막대(지출은 소비/비소비 누적), 순자산 선.
// dataviz 기준: 막대 ≤24px·윗끝 4px 둥글게·바닥은 직각, 맞닿는 면 사이 2px 여백, 선 2px, 격자는 가는 실선,
// 글자는 텍스트 색(계열 색을 글자에 쓰지 않음), 범례 항상 표시, 마우스·키보드 포커스 모두 툴팁.
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

export const SERIES = { income: "#257de0", consumption: "#f47230", nonConsumption: "#00b894" } as const;
const GRID = "#e7e7e7", AXIS = "#c2c2c2", INK2 = "#666666", SURFACE = "#ffffff";

const compact = new Intl.NumberFormat("ko-KR", { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat("ko-KR");
export const compactWon = (n: number) => compact.format(n);
const won = (n: number) => `${full.format(n)}원`;

function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e!.contentRect.width)));
    ro.observe(el);
    setW(Math.floor(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** 깔끔한 눈금(1·2·5 × 10^k) */
function niceTicks(min: number, max: number, count = 4): number[] {
  if (min === max) max = min + 1;
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const out: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) out.push(Math.round(v));
  return out;
}

/** 윗끝만 둥근 막대(바닥 직각). 높이가 음수면 아래로 자라고 아랫끝이 둥글다. */
function barPath(x: number, base: number, top: number, w: number, roundEnd: boolean): string {
  const up = top < base;
  const h = Math.abs(base - top);
  const r = roundEnd ? Math.min(4, w / 2, h) : 0;
  if (up) return `M${x},${base}V${top + r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top + r}V${base}Z`;
  return `M${x},${base}V${top - r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top - r}V${base}Z`;
}

export function Legend({ items }: { items: { color: string; label: string; line?: boolean }[] }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs" style={{ color: INK2 }}>
      {items.map((i) => (
        <span key={i.label} className="flex items-center gap-1.5">
          {i.line ? <span className="inline-block h-0.5 w-3.5 rounded" style={{ background: i.color }} />
            : <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: i.color }} />}
          {i.label}
        </span>
      ))}
    </div>
  );
}

function Tooltip({ x, width, children }: { x: number; width: number; children: ReactNode }) {
  const left = Math.min(Math.max(x - 90, 0), Math.max(width - 180, 0));
  return (
    <div role="status" className="pointer-events-none absolute top-0 z-10 w-[180px] rounded-lg bg-white p-2 text-xs shadow-lg ring-1 ring-black/10" style={{ left }}>
      {children}
    </div>
  );
}

function TipRow({ color, label, value, line = true }: { color?: string; label: string; value: number; line?: boolean }) {
  return (
    <div className="flex items-center gap-1.5">
      {color ? <span className={`inline-block shrink-0 rounded ${line ? "h-0.5 w-3" : "h-2 w-2"}`} style={{ background: color }} /> : <span className="w-3" />}
      <span className="tabular font-semibold text-slate-900">{won(value)}</span>
      <span className="ml-auto text-slate-500">{label}</span>
    </div>
  );
}

const PLOT_H = 200, X_BAND = 24, LEFT = 48, RIGHT = 8, TOP = 8;

export interface IncomeExpenseDatum {
  key: string;
  label: string;
  /** 툴팁 제목 */
  title: string;
  income: number;
  consumption: number;
  nonConsumption: number;
}

/** 기간별 수입 막대와 지출 누적 막대(소비지출 아래, 비소비지출 위) */
export function IncomeExpenseChart({ data, ariaLabel }: { data: IncomeExpenseDatum[]; ariaLabel: string }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const plotW = Math.max(width - LEFT - RIGHT, 1);
  const values = data.flatMap((d) => [d.income, d.consumption + d.nonConsumption, d.consumption, d.nonConsumption]);
  const ticks = niceTicks(Math.min(0, ...values), Math.max(0, ...values));
  const lo = ticks[0]!, hi = ticks[ticks.length - 1]!;
  const y = (v: number) => TOP + PLOT_H - ((v - lo) / (hi - lo)) * PLOT_H;
  const band = plotW / Math.max(data.length, 1);
  const barW = Math.max(Math.min(24, band * 0.32), 2);
  const every = Math.max(1, Math.ceil((data.length * 44) / plotW));
  const d = hover !== null ? data[hover] : null;

  return (
    <div ref={ref} className="relative" onPointerLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={TOP + PLOT_H + X_BAND} role="img" aria-label={ariaLabel}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={LEFT} x2={width - RIGHT} y1={y(t)} y2={y(t)} stroke={t === 0 ? AXIS : GRID} strokeWidth={1} />
              <text x={LEFT - 6} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill={INK2} className="tabular">{compactWon(t)}</text>
            </g>
          ))}
          {data.map((v, i) => {
            const cx = LEFT + band * i + band / 2;
            const dim = hover !== null && hover !== i ? 0.45 : 1;
            const base = y(0);
            const consTop = y(v.consumption);
            // 두 조각 사이 2px 여백: 위 조각은 아래 조각 끝에서 2px 띄워 시작한다
            const nonBase = v.consumption > 0 && v.nonConsumption > 0 ? consTop - 2 : base;
            const nonTop = nonBase - (base - y(v.nonConsumption));
            return (
              <g key={v.key} opacity={dim}>
                {v.income !== 0 && <path d={barPath(cx - barW - 1, base, y(v.income), barW, true)} fill={SERIES.income} />}
                {v.consumption !== 0 && <path d={barPath(cx + 1, base, consTop, barW, v.nonConsumption <= 0)} fill={SERIES.consumption} />}
                {v.nonConsumption > 0 && <path d={barPath(cx + 1, nonBase, nonTop, barW, true)} fill={SERIES.nonConsumption} />}
                {i % every === 0 && (
                  <text x={cx} y={TOP + PLOT_H + 16} textAnchor="middle" fontSize={11} fill={INK2}>{v.label}</text>
                )}
                <rect x={LEFT + band * i} y={TOP} width={band} height={PLOT_H} fill="transparent" tabIndex={0}
                  aria-label={`${v.title} 수입 ${won(v.income)}, 소비지출 ${won(v.consumption)}, 비소비지출 ${won(v.nonConsumption)}`}
                  onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} className="outline-none" />
              </g>
            );
          })}
        </svg>
      )}
      {d && hover !== null && (
        <Tooltip x={LEFT + band * hover + band / 2} width={width}>
          <div className="mb-1 text-slate-500">{d.title}</div>
          <TipRow color={SERIES.income} label="수입" value={d.income} line={false} />
          <TipRow color={SERIES.consumption} label="소비지출" value={d.consumption} line={false} />
          <TipRow color={SERIES.nonConsumption} label="비소비지출" value={d.nonConsumption} line={false} />
          <div className="mt-1 border-t border-slate-100 pt-1">
            <TipRow label="흑자액" value={d.income - d.consumption - d.nonConsumption} />
          </div>
        </Tooltip>
      )}
    </div>
  );
}

export interface NetAssetDatum {
  key: string;
  label: string;
  title: string;
  value: number;
  assets: number;
  liabilities: number;
}

/** 월말 순자산 선(한 계열이라 범례 없이 제목이 이름). 십자선이 가장 가까운 달을 찾는다. */
export function NetAssetChart({ data, ariaLabel }: { data: NetAssetDatum[]; ariaLabel: string }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const right = 64; // 끝 값 라벨 자리
  const plotW = Math.max(width - LEFT - right, 1);
  const vals = data.map((d) => d.value);
  const ticks = niceTicks(Math.min(...vals), Math.max(...vals));
  const lo = ticks[0]!, hi = ticks[ticks.length - 1]!;
  const y = (v: number) => TOP + PLOT_H - ((v - lo) / (hi - lo)) * PLOT_H;
  const x = (i: number) => LEFT + (data.length === 1 ? plotW / 2 : (plotW * i) / (data.length - 1));
  const every = Math.max(1, Math.ceil((data.length * 44) / plotW));
  const path = data.map((d, i) => `${i ? "L" : "M"}${x(i)},${y(d.value)}`).join("");
  const last = data[data.length - 1]!;
  const d = hover !== null ? data[hover] : null;

  const nearest = (clientX: number, el: Element) => {
    const px = clientX - el.getBoundingClientRect().left;
    const i = data.length === 1 ? 0 : Math.round(((px - LEFT) / plotW) * (data.length - 1));
    return Math.min(Math.max(i, 0), data.length - 1);
  };

  return (
    <div ref={ref} className="relative">
      {width > 0 && (
        <svg width={width} height={TOP + PLOT_H + X_BAND} role="img" aria-label={ariaLabel} tabIndex={0} className="outline-none"
          onPointerMove={(e) => setHover(nearest(e.clientX, e.currentTarget))} onPointerLeave={() => setHover(null)}
          onFocus={() => setHover(data.length - 1)} onBlur={() => setHover(null)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") setHover((h) => Math.max((h ?? data.length) - 1, 0));
            if (e.key === "ArrowRight") setHover((h) => Math.min((h ?? -1) + 1, data.length - 1));
          }}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={LEFT} x2={width - right} y1={y(t)} y2={y(t)} stroke={t === 0 ? AXIS : GRID} strokeWidth={1} />
              <text x={LEFT - 6} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill={INK2} className="tabular">{compactWon(t)}</text>
            </g>
          ))}
          {data.map((v, i) => i % every === 0 && (
            <text key={v.key} x={x(i)} y={TOP + PLOT_H + 16} textAnchor="middle" fontSize={11} fill={INK2}>{v.label}</text>
          ))}
          <path d={path} fill="none" stroke={SERIES.income} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <circle cx={x(data.length - 1)} cy={y(last.value)} r={4} fill={SERIES.income} stroke={SURFACE} strokeWidth={2} />
          <text x={x(data.length - 1) + 8} y={y(last.value)} dy="0.32em" fontSize={11} fill="#191919" className="tabular">{compactWon(last.value)}</text>
          {hover !== null && (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={TOP} y2={TOP + PLOT_H} stroke={AXIS} strokeWidth={1} />
              <circle cx={x(hover)} cy={y(data[hover]!.value)} r={4} fill={SERIES.income} stroke={SURFACE} strokeWidth={2} />
            </g>
          )}
        </svg>
      )}
      {d && hover !== null && (
        <Tooltip x={x(hover)} width={width}>
          <div className="mb-1 text-slate-500">{d.title}</div>
          <TipRow color={SERIES.income} label="순자산" value={d.value} />
          <TipRow label="자산" value={d.assets} />
          <TipRow label="부채" value={d.liabilities} />
        </Tooltip>
      )}
    </div>
  );
}

/** 한 전체를 나눈 굵은 띠(28px). 칸이 좁으면 글자 없이, 값은 아래 목록·툴팁에 있다. */
export function SegmentedBar({ parts, ariaLabel }: { parts: { key: string; label: string; amount: number; color: string; ink: string }[]; ariaLabel: string }) {
  const total = parts.reduce((n, p) => n + Math.max(p.amount, 0), 0);
  if (total <= 0) return null;
  return (
    <div role="img" aria-label={ariaLabel} className="flex h-7 w-full gap-0.5">
      {parts.filter((p) => p.amount > 0).map((p) => {
        const share = p.amount / total;
        return (
          <div key={p.key} title={`${p.label} ${won(p.amount)} (${Math.round(share * 100)}%)`}
            className="flex items-center rounded px-1.5 text-xs font-medium" style={{ width: `${share * 100}%`, background: p.color, color: p.ink }}>
            {share >= 0.12 && `${Math.round(share * 100)}%`}
          </div>
        );
      })}
    </div>
  );
}
