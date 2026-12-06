import { useState } from "react";
import type { InboxResponse } from "../../shared/api";
import { Card, EntryRow, Empty, ErrorBox, Loading } from "../components/ui";
import { useApi } from "../lib/api";
import { SourceCard } from "./EntrySheet";

const STEP = 30;

/** 검토함: 확정되지 않은 전표와, 전표로 만들지 못한 원본. 초안은 상세 패널에서 확정·삭제한다. */
export function Inbox({ ledgerId, version, onOpenEntry }: { ledgerId: string; version: number; onOpenEntry: (id: string) => void }) {
  const { data, error, reload } = useApi<InboxResponse>(`/ledgers/${ledgerId}/inbox`, version);
  const [srcShown, setSrcShown] = useState(STEP);

  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-3">
      <p className="text-xs text-slate-400">
        초안을 누르면 고치거나 확정할 수 있고, 직접 입력한 초안은 삭제할 수도 있습니다. 원본 연결·제외는 이후 단계(AI 보정 포함)에서 추가됩니다.
      </p>

      <Card title={`초안 전표 ${data.drafts.length}건`}>
        {data.drafts.length === 0 ? (
          <Empty>확정을 기다리는 전표가 없습니다.</Empty>
        ) : (
          <div className="-mx-2 divide-y divide-slate-100">
            {data.drafts.map((d) => (
              <EntryRow key={d.id} entry={d} onOpen={onOpenEntry}>
                {d.reasons.length > 0 && (
                  <div className="mt-0.5 line-clamp-2 text-xs text-amber-800">{d.reasons.join(" · ")}</div>
                )}
              </EntryRow>
            ))}
          </div>
        )}
      </Card>

      <Card title={`확인할 원본 ${data.sources.length}건`}>
        {data.sources.length === 0 ? (
          <Empty>확인할 원본이 없습니다.</Empty>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-slate-400">전표로 옮기지 못하고 원본으로만 보관한 기록입니다. 장부 금액에는 반영되지 않았습니다.</p>
            {data.sources.slice(0, srcShown).map((s) => (
              <SourceCard key={s.id} source={s} />
            ))}
            {srcShown < data.sources.length && (
              <button
                onClick={() => setSrcShown((n) => n + STEP)}
                className="w-full rounded-xl py-2 text-sm text-teal-700 ring-1 ring-slate-200 hover:bg-slate-50"
              >
                더 보기 ({srcShown}/{data.sources.length})
              </button>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
