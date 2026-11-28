/**
 * 일일 보안점검 읽기 (Office Script)
 *
 * 엑셀 모양: 한 파일에 월별 시트
 *   3행 D열부터 날짜 (하루 3열: 정상 / 이상 / 비고)
 *   B열 구분 (세로 병합 가능), C열 점검 항목, "점검자" 행이 있으면 함께 읽음
 * 이 스크립트는 파일을 읽기만 하고 아무것도 고치지 않습니다.
 *
 * fromDate: 이 날짜부터 오늘(한국 시간)까지 돌려줍니다. 비워 두면 최근 5일.
 *           처음 한 번 과거 기록을 넣을 때만 "2026-09-01"처럼 적습니다.
 */
function main(workbook: ExcelScript.Workbook, fromDate?: string): CheckResult {
  const today = kstToday();
  const from = /^\d{4}-\d{2}-\d{2}$/.test(fromDate || "") ? (fromDate as string) : addDays(today, -5);
  const sheets: SheetData[] = workbook.getWorksheets().map((ws) => {
    const used = ws.getUsedRange(true);
    if (!used) return { name: ws.getName(), values: [] };
    return { name: ws.getName(), values: ws.getRange("A1").getBoundingRect(used).getValues() };
  });
  const result = parseCheckBook(sheets, workbook.getName(), from, today);
  // Excel에서 직접 실행하면 아래 '출력'에 요약이 보입니다
  console.log(`${result.from} ~ ${result.to} · 읽은 시트 ${result.sheetsRead}개 · 점검 항목 ${result.itemCount}개 · 날짜 ${result.days.length}일 · 기록 ${result.records.length}줄`);
  result.days.forEach((d) => console.log(`${d.dateLabel} ${d.verdict}${d.badItems ? " (" + d.badItems + ")" : ""}`));
  result.warnings.forEach((w) => console.log("확인 필요: " + w));
  return result;
}

// ---------- 결과 모양 (Power Automate에서 이 이름 그대로 보입니다) ----------
interface CheckRecord {
  key: string;        // 날짜#항목코드 (목록에서 같은 줄을 찾는 열쇠)
  date: string;       // 2026-11-27
  dateLabel: string;  // 11.27 (금)
  category: string;   // 구분
  item: string;       // 점검 항목
  result: string;     // 정상 / 이상 / 미점검
  note: string;       // 비고
  inspector: string;  // 점검자
}
interface DaySummary {
  key: string;        // 2026-11-27
  date: string;
  dateLabel: string;
  ok: number;
  bad: number;
  none: number;
  total: number;
  verdict: string;    // 정상 / 이상 / 일부 미점검 / 기록 없음
  badItems: string;   // 이상 항목 이름, 쉼표로 구분
  inspector: string;
}
interface CheckResult {
  from: string;
  to: string;
  sheetsRead: number;
  itemCount: number;
  days: DaySummary[];
  records: CheckRecord[];
  warnings: string[];
}
interface SheetData { name: string; values: (string | number | boolean)[][]; }
interface YearMonth { y: number; m: number; }
interface Mark { category: string; item: string; result: string; note: string; }
interface DayAcc { marks: Mark[]; inspector: string; }

// 셀 위치 (0부터 센 번호): 3행 = 2, 본문 시작 5행 = 4, D열 = 3, B열 = 1, C열 = 2
const DATE_ROW = 2;
const BODY_ROW = 4;
const FIRST_COL = 3;
const SPAN = 3;
const CAT_COL = 1;
const ITEM_COL = 2;
const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"];

function parseCheckBook(sheets: SheetData[], fileName: string, from: string, today: string): CheckResult {
  const fileYear = (fileName.match(/(20\d{2})/) || [])[1];
  const fallbackYear = fileYear ? Number(fileYear) : Number(today.slice(0, 4));
  const days = new Map<string, DayAcc>();
  const items = new Set<string>();
  const warnings: string[] = [];
  let sheetsRead = 0;

  sheets.forEach((sh) => {
    const ym = yearMonthFromName(sh.name);
    const year = ym && ym.y ? ym.y : fallbackYear;
    const hdr = sh.values[DATE_ROW] || [];
    const blocks: { col: number; date: string }[] = [];
    for (let c = FIRST_COL; c < hdr.length; c += SPAN) {
      let d: string | null = null;
      for (let j = 0; j < SPAN && !d; j++) d = headerDate(hdr[c + j], ym, year);
      if (d) blocks.push({ col: c, date: d });
    }
    if (!blocks.length) {
      warnings.push(`'${sh.name}' 시트는 3행에서 날짜를 찾지 못해 건너뛰었어요`);
      return;
    }
    sheetsRead++;
    let cat = "";
    let empty = 0;
    for (let r = BODY_ROW; r < sh.values.length && empty < 6; r++) {
      const row = sh.values[r] || [];
      const b = str(row[CAT_COL]);
      const it = str(row[ITEM_COL]);
      if (!b && !it) { empty++; continue; }
      empty = 0;
      if (b) cat = b;
      const label = it || b;
      if (/점검자|확인자|담당자|서명|결재/.test(label)) {
        blocks.forEach((k) => {
          const v = [0, 1, 2].map((j) => str(row[k.col + j])).filter((x) => x !== "")[0];
          if (v) acc(days, k.date).inspector = v;
        });
        continue;
      }
      if (!it) continue;
      items.add(cat + "|" + it);
      blocks.forEach((k) => {
        const note = str(row[k.col + 2]);
        const result = marked(row[k.col + 1]) ? "이상" : marked(row[k.col]) ? "정상" : note ? "이상" : "미점검";
        acc(days, k.date).marks.push({ category: cat, item: it, result, note });
      });
    }
  });

  const dayList: DaySummary[] = [];
  const records: CheckRecord[] = [];
  Array.from(days.keys()).sort().forEach((date) => {
    if (date < from || date > today) return;
    const d = days.get(date) as DayAcc;
    const ok = d.marks.filter((x) => x.result === "정상").length;
    const bad = d.marks.filter((x) => x.result === "이상").length;
    const none = d.marks.length - ok - bad;
    const wd = weekday(date);
    let verdict = bad ? "이상" : none ? "일부 미점검" : "정상";
    if (ok + bad === 0) {
      // 주말이나 아직 작성 전인 오늘은 건너뜀. 지난 평일만 '기록 없음'으로 남김
      if (wd === 0 || wd === 6 || date === today) return;
      verdict = "기록 없음";
    }
    const label = dateLabel(date);
    dayList.push({
      key: date, date, dateLabel: label, ok, bad, none, total: d.marks.length, verdict,
      badItems: d.marks.filter((x) => x.result === "이상").map((x) => x.item).join(", "),
      inspector: d.inspector,
    });
    if (ok + bad === 0) return;
    d.marks.forEach((x) => records.push({
      key: date + "#" + hash(x.category + "|" + x.item), date, dateLabel: label,
      category: x.category, item: x.item, result: x.result, note: x.note, inspector: d.inspector,
    }));
  });
  return { from, to: today, sheetsRead, itemCount: items.size, days: dayList, records, warnings };
}

// ---------- 도우미 ----------
function acc(days: Map<string, DayAcc>, date: string): DayAcc {
  let d = days.get(date);
  if (!d) { d = { marks: [], inspector: "" }; days.set(date, d); }
  return d;
}
function str(v: string | number | boolean | undefined): string {
  return v === undefined || v === null ? "" : String(v).trim();
}
// 비어 있지 않으면 표시한 것으로 봄. X, -, 0 같은 값은 표시 안 한 것으로 봄
function marked(v: string | number | boolean | undefined): boolean {
  if (v === true) return true;
  if (typeof v === "number") return v !== 0;
  const s = str(v);
  return s !== "" && !/^(x|×|✕|✗|-|n|no|0|false|아니오|해당\s*없음)$/i.test(s);
}
function pad(n: number): string { return (n < 10 ? "0" : "") + n; }
function isoUTC(t: Date): string { return t.getUTCFullYear() + "-" + pad(t.getUTCMonth() + 1) + "-" + pad(t.getUTCDate()); }
function mkDate(y: number, m: number, d: number): string | null {
  if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 ? isoUTC(t) : null;
}
function addDays(iso: string, k: number): string {
  const p = iso.split("-").map(Number);
  return isoUTC(new Date(Date.UTC(p[0], p[1] - 1, p[2] + k)));
}
function weekday(iso: string): number {
  const p = iso.split("-").map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
}
function dateLabel(iso: string): string { return iso.slice(5, 7) + "." + iso.slice(8, 10) + " (" + WEEKDAY[weekday(iso)] + ")"; }
function kstToday(): string { return isoUTC(new Date(Date.now() + 9 * 3600 * 1000)); }
function yearMonthFromName(name: string): YearMonth | null {
  let m = name.match(/(20\d{2})\s*[.\-_/년]?\s*(\d{1,2})/);
  if (m) return { y: Number(m[1]), m: Number(m[2]) };
  m = name.match(/(\d{1,2})\s*월/);
  if (m) return { y: 0, m: Number(m[1]) };
  m = name.match(/^\s*(\d{1,2})\s*$/);
  if (m) return { y: 0, m: Number(m[1]) };
  return null;
}
// 3행 날짜 칸: 엑셀 날짜, 숫자(1~31), "11/1", "11.1", "2026-11-01", "1일" 모두 읽음
function headerDate(v: string | number | boolean | undefined, ym: YearMonth | null, year: number): string | null {
  if (typeof v === "number") {
    if (v > 59 && v < 80000) return isoUTC(new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000));
    if (v >= 1 && v <= 31 && ym) return mkDate(year, ym.m, Math.round(v));
    return null;
  }
  const s = str(v);
  let m = s.match(/(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/);
  if (m) return mkDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = s.match(/(\d{1,2})\s*[.\/월]\s*(\d{1,2})/);
  if (m) return mkDate(year, Number(m[1]), Number(m[2]));
  m = s.match(/^(\d{1,2})\s*일?(\s|\(|$)/);
  if (m && ym) return mkDate(year, ym.m, Number(m[1]));
  return null;
}
// 항목 이름을 짧은 영문·숫자 코드로 (목록 검색에 쓰는 열쇠에 특수문자가 들어가지 않게)
function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
