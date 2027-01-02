// 달력과 연도 전환 테스트. 실제 파일 대신 같은 구조의 합성 엑셀을 만들고, OneDrive는 가짜로 바꿔서 화면까지 돌려봄.
// 사용법: node test/year-switch.mjs [스크린샷 저장 폴더]
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import JSZip from "jszip";
import { openWorkbook, readMonth, checkCalendar, fileYear } from "../src/workbook.js";
import { makeXlsx, appServer } from "./helpers.mjs";
import { DEFAULT_PATH } from "../src/config.js";
const { chromium } = createRequire(import.meta.url)("playwright");
const shots = process.argv[2];

const ok = m => console.log("✓", m);

/* 1) 달력: 읽은 날짜·요일이 실제 달력과 하루도 안 틀리는지 */
for (let y = 2024; y <= 2035; y++) {
  const wb = await openWorkbook(JSZip, await makeXlsx(y, "Self칭찬"));
  assert.equal(await fileYear(wb), y);
  assert.deepEqual(await checkCalendar(wb, y), []);
}
ok("2024~2035년 모든 날짜·요일 일치 (윤년 포함)");
const short = await checkCalendar(await openWorkbook(JSZip, await makeXlsx(2027, "Self칭찬", 5)), 2027);
assert.deepEqual(short, ["2027-01-31 칸 없음", "2027-05-30 칸 없음", "2027-05-31 칸 없음", "2027-10-31 칸 없음"]);
ok("6주 줄이 빠진 파일을 잡아냄: " + short.join(", "));

/* 2) 화면: 가짜 OneDrive로 2026 → 2027 전환 */
const P = { 2026: "부동산/2026 목실감.xlsx", 2027: DEFAULT_PATH };
const files = { [P[2026]]: await makeXlsx(2026, "반성할점"), [P[2027]]: await makeXlsx(2027, "Self칭찬") };
const hooks = {}, server = await appServer(files, hooks);
const browser = await chromium.launch();
const errors = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, timezoneId: "Asia/Seoul", locale: "ko-KR" });
  await ctx.route(/fonts\.|cdn\./, r => r.abort());
  const page = await ctx.newPage();
  page.on("pageerror", e => errors.push(e.message)); page.on("dialog", d => d.accept());
  await page.clock.setFixedTime(new Date("2026-12-31T22:00:00+09:00"));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(p => localStorage.setItem("mok.path", JSON.stringify(p)), P[2026]); await page.reload(); // 지난해 파일을 쓰던 상태
  const title = () => page.locator(".daytitle h2").textContent();
  const shot = async n => { if (shots) await page.screenshot({ path: path.join(shots, n + ".png") }); };
  const setPath = async p => { await page.click("#openSettings"); await page.fill("#pathIn", p); await page.click("#pathSave"); await page.waitForFunction(l => document.querySelector("#sync")?.textContent.includes(l) || /저장 안 한/.test(document.querySelector("#sync")?.textContent), p.split("/")[1]); await page.waitForTimeout(200); };
  const read = async (y, iso) => (await readMonth(await openWorkbook(JSZip, files[P[y]]), +iso.slice(5, 7))).find(d => d.date === iso);
  const save = async () => { await page.click("#saveBtn"); await page.waitForFunction(() => /저장됨/.test(document.querySelector("#sync").textContent) || document.querySelector(".sync.err") || /저장 안 한/.test(document.querySelector("#sync").textContent)); await page.waitForTimeout(200); };

  await page.waitForSelector(".daytitle");
  assert.equal(await title(), "12월 31일 (목)");
  await page.fill('[data-g="0"]', "2026 마지막 감사");
  ok("12/31(목) 화면, 저장 안 한 기록 남김");

  await page.clock.setFixedTime(new Date("2027-01-01T08:00:00+09:00"));
  await page.reload(); await page.waitForSelector(".year-note");
  assert.match(await page.locator(".year-note").first().textContent(), /2026년/); await shot("1-new-year-old-file");
  ok("새해에 2026 파일이면 안내가 뜸");

  await setPath(P[2027]);
  assert.equal(await title(), "1월 1일 (금)");
  assert.match(await page.locator(".year-note").textContent(), /1일\(2026\.12\.31\)/);
  assert.equal(await page.locator(".savebar").isHidden(), true);
  assert.equal(await page.locator('label[for="n-Self칭찬"]').count(), 1);
  assert.equal(await page.locator('label[for="n-반성할점"]').count(), 0);
  ok("2027 전환: 1/1(금), Self칭찬 칸 표시, 2026 기록 보관 안내");

  await page.fill('textarea[data-n="Self칭찬"]', "잘했다!"); await shot("2-2027-self");
  await page.fill('[data-g="0"]', "2027 첫 감사"); await save();
  const d = await read(2027, "2027-01-01");
  assert.equal(d.gratitude[0], "2027 첫 감사"); assert.equal(d.notes.find(n => n.k === "Self칭찬").v, "잘했다!");
  ok("2026 기록이 남아 있어도 2027 저장됨 (Self칭찬 포함)");

  // 저장하는 도중에 더 고친 내용이 사라지지 않는지
  await page.fill('[data-g="1"]', "저장 전"); let typed = false;
  hooks.onPut = async () => { if (!typed) { typed = true; await page.fill('[data-g="1"]', "저장 중 추가"); } };
  await save(); hooks.onPut = null;
  assert.equal(await page.inputValue('[data-g="1"]'), "저장 중 추가"); await save();
  assert.equal((await read(2027, "2027-01-01")).gratitude[1], "저장 중 추가");
  ok("저장 도중 고친 내용도 보존");

  // 화면 달력 2027년 365일을 실제 달력과 비교
  await page.click('[data-tab="share"]');
  for (let m = 1; m <= 12; m++) {
    const got = await page.$$eval(".cal > *", els => els.filter(e => !e.classList.contains("dow")).map((e, i) => (e.dataset.pick ? [e.dataset.pick, i % 7, e.disabled] : null)).filter(Boolean));
    const last = new Date(Date.UTC(2027, m, 0)).getUTCDate();
    assert.deepEqual(got, Array.from({ length: last }, (_, i) => { const iso = `2027-${String(m).padStart(2, "0")}-${String(i + 1).padStart(2, "0")}`; return [iso, new Date(iso + "T00:00:00Z").getUTCDay(), false]; }));
    if (m === 1) await shot("3-calendar-jan");
    if (m < 12) { await page.click('[data-sm="1"]'); await page.waitForFunction(k => document.querySelector(".monthbar strong").textContent === `2027년 ${k}월`, m + 1); }
  }
  await page.click('[data-tab="day"]'); let n = 0;
  for (;;) {
    const w = await page.$$eval(".wd", els => els.map(e => [e.dataset.date, e.disabled, e.querySelector("small").textContent, +e.querySelector("b").textContent]));
    w.forEach(([iso, dis, dow, num], i) => { assert.equal(new Date(iso + "T00:00:00Z").getUTCDay(), i); assert.equal("일월화수목금토"[i], dow); assert.equal(+iso.slice(8), num); assert.equal(dis, !iso.startsWith("2027")); if (!dis) n++; });
    if (w.some(x => x[0] === "2027-12-31")) break;
    await page.click('[data-wk="7"]'); await page.waitForFunction(k => document.querySelector(".wd").dataset.date !== k, w[0][0]);
  }
  assert.equal(n, 365);
  ok("올리기 달력·주간 날짜 줄 모두 2027년 365일 일치");

  // 해의 첫 주·마지막 주: 같은 요일이 다른 해여도 그 주로 넘어가야 함 (1/3(일) → 1/1(금), 12/25(토) → 12/31(금))
  const wk = async (dir, want) => { await page.click(`[data-wk="${dir}"]`); await page.waitForTimeout(100); assert.equal(await title(), want); };
  const swipe = async (dx, want) => { const b = await page.locator(".week").boundingBox(), x = b.x + b.width / 2, y = b.y + b.height / 2; await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y, { steps: 5 }); await page.mouse.up(); await page.waitForTimeout(500); assert.equal(await title(), want); };
  await page.click('[data-date="2027-12-26"]'); await wk(-7, "12월 19일 (일)");
  await page.click('[data-date="2027-12-25"]'); await wk(7, "12월 31일 (금)"); await wk(7, "12월 31일 (금)");
  assert.match(await page.locator(".toast").last().textContent(), /2028년/);
  await page.clock.setFixedTime(new Date("2027-01-03T00:22:00+09:00")); await page.evaluate(() => scrollTo(0, 0));
  await page.reload(); await page.waitForSelector(".daytitle"); assert.equal(await title(), "1월 3일 (일)");
  await wk(-7, "1월 1일 (금)"); await shot("4-first-week"); await wk(-7, "1월 1일 (금)");
  assert.match(await page.locator(".toast").last().textContent(), /2026년/);
  await wk(7, "1월 8일 (금)"); await page.click('[data-date="2027-01-04"]');
  await swipe(150, "1월 1일 (금)"); await swipe(150, "1월 1일 (금)"); await swipe(-150, "1월 8일 (금)");
  ok("해의 첫 주·마지막 주로도 넘어감 (버튼·밀기), 다른 해는 안내");
  await page.clock.setFixedTime(new Date("2027-01-01T08:00:00+09:00"));

  await setPath(P[2026]);
  assert.equal(await page.locator(".savebar").isVisible(), true); await save();
  assert.equal((await read(2026, "2026-12-31")).gratitude[0], "2026 마지막 감사");
  ok("2026 파일로 돌아가면 보관한 기록이 저장됨");

  // 경로를 바꾼 적 없는 기기: 보관된 2026 파일과 저장 안 한 기록이 있어도 새 기본 파일이 열리는지
  await page.fill('[data-g="1"]', "2026 남은 감사"); await page.evaluate(() => localStorage.removeItem("mok.path"));
  await page.reload(); await page.waitForSelector(".daytitle");
  assert.equal(await title(), "1월 1일 (금)"); assert.equal(await page.inputValue('[data-g="0"]'), "2027 첫 감사");
  assert.match(await page.locator(".year-note").textContent(), /1일\(2026\.12\.31\)/);
  ok("경로를 바꾼 적 없으면 업데이트 뒤 기본 2027 파일로 열리고 2026 기록은 보관됨");
  assert.deepEqual(errors, []); ok("화면 오류 없음");
} finally { await browser.close(); server.close(); }
