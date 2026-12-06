// 고정거래 일정 계산(shared/schedule.ts)
import { describe, expect, it } from "vitest";
import { addDays, nextAfter, nextOnOrAfter, occurrencesBetween, parseSchedule, scheduleLabel } from "../../shared/schedule";

describe("일정", () => {
  it("매월 N일: 당일 포함, 지났으면 다음 달", () => {
    const s = { unit: "MONTH", day_of_month: 21 } as const;
    expect(nextOnOrAfter(s, "2026-12-07")).toBe("2026-12-21");
    expect(nextOnOrAfter(s, "2026-12-21")).toBe("2026-12-21");
    expect(nextOnOrAfter(s, "2026-12-22")).toBe("2027-01-21");
    expect(nextAfter(s, "2026-12-21")).toBe("2027-01-21");
  });
  it("매월 31일은 짧은 달에 말일, 다음 달에는 다시 31일", () => {
    const s = { unit: "MONTH", day_of_month: 31 } as const;
    expect(occurrencesBetween(s, "2027-01-01", "2027-05-31")).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]);
    expect(nextOnOrAfter(s, "2028-02-01")).toBe("2028-02-29");
  });
  it("매주 요일, 매년 M월 D일", () => {
    expect(occurrencesBetween({ unit: "WEEK", weekday: "MON" }, "2026-12-06", "2026-12-21")).toEqual(["2026-12-07", "2026-12-14", "2026-12-21"]);
    const y = { unit: "YEAR", month: 2, day_of_month: 29 } as const;
    expect(nextOnOrAfter(y, "2026-03-01")).toBe("2027-02-28");
    expect(nextAfter(y, "2027-02-28")).toBe("2028-02-29");
  });
  it("형식 검사와 표시", () => {
    expect(parseSchedule({ unit: "MONTH", day_of_month: 0 })).toBeNull();
    expect(parseSchedule({ unit: "WEEK", weekday: "XYZ" })).toBeNull();
    expect(parseSchedule({ unit: "MONTH", day_of_month: 5, extra: 1 })).toEqual({ unit: "MONTH", day_of_month: 5 });
    expect(scheduleLabel({ unit: "MONTH", day_of_month: 31 })).toBe("매월 31일(짧은 달은 말일)");
    expect(scheduleLabel({ unit: "WEEK", weekday: "THU" })).toBe("매주 목요일");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});
