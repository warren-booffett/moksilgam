// 달력과 연도 전환 테스트. 실제 파일 대신 같은 구조의 합성 엑셀을 만들고, OneDrive는 가짜로 바꿔서 화면까지 돌려봄.
// 사용법: node test/year-switch.mjs [스크린샷 저장 폴더]
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import JSZip from "jszip";
import { openWorkbook, readMonth, checkCalendar, fileYear, colName } from "../src/workbook.js";
const { chromium } = createRequire(import.meta.url)("playwright");
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const shots = process.argv[2];

const LABELS = ["원씽", "목표1", "목표2", "목표3", "합계", "감사일기", "감사일기", "확언", "잘한점", "아쉬운점"];
// maxWeeks를 5로 주면 6주짜리 달의 마지막 줄이 빠진 잘못된 파일이 됨
async function makeXlsx(year, last, maxWeeks = 6) {
  const z = new JSZip(), names = [], labels = [...LABELS, last];
  const s = (r, v) => `<c r="${r}" t="inlineStr"><is><t>${v}</t></is></c>`;
  for (let m = 1; m <= 12; m++) {
    const first = Date.UTC(year, m - 1, 1) / 864e5 + 25569, start = first - new Date(Date.UTC(year, m - 1, 1)).getUTCDay();
    const len = new Date(Date.UTC(year, m, 0)).getUTCDate();
    let rows = "", r = 5;
    for (let w = 0; w < maxWeeks && start + w * 7 < first + len; w++) {
      const cols = [2, 7, 12, 17, 22, 27, 32], r0 = r;
      rows += `<row r="${r}">${cols.map((c, i) => `<c r="${colName(c)}${r}"><f>A1</f><v>${start + w * 7 + i}</v></c>`).join("")}</row>`;
      for (const l of labels) {
        r++;
        rows += `<row r="${r}">${s("A" + r, l)}${cols.map(c => (l === "합계" ? s(colName(c) + r, "합계") + `<c r="${colName(c + 2)}${r}"><f>SUM(${colName(c + 2)}${r0 + 1}:${colName(c + 2)}${r - 1})</f><v>0</v></c>` : "")).join("")}</row>`;
      }
      r++;
    }
    names.push(`<sheet name="${m}월" sheetId="${m}" r:id="r${m}"/>`);
    z.file(`xl/worksheets/s${m}.xml`, `<worksheet><sheetData>${rows}</sheetData></worksheet>`);
  }
  z.file("xl/workbook.xml", `<workbook><sheets>${names.join("")}</sheets><calcPr calcId="1"/></workbook>`);
  z.file("xl/_rels/workbook.xml.rels", `<Relationships>${names.map((_, i) => `<Relationship Id="r${i + 1}" Target="worksheets/s${i + 1}.xml"/>`).join("")}</Relationships>`);
  return z.generateAsync({ type: "nodebuffer" });
}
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
const files = { "부동산/2026 목실감.xlsx": await makeXlsx(2026, "반성할점"), "부동산/2027 목실감.xlsx": await makeXlsx(2027, "Self칭찬") };
const ver = {};
const fake = `
  export const oneDriveConfigured = () => true;
  export const signedInAccount = async () => ({ username: "test" });
  export const signIn = async () => {}, signOut = async () => {}, reauth = async () => false;
  export const localFileSource = () => { throw new Error("안 씀"); };
  export function oneDriveSource(p) { const u = "/od?p=" + encodeURIComponent(p); return { kind: "onedrive", path: p, label: p.split("/").pop(),
    async load() { const r = await fetch(u); if (!r.ok) throw new Error("파일 없음"); return { data: await r.arrayBuffer(), version: r.headers.get("x-v") }; },
    async save(b) { const r = await fetch(u, { method: "PUT", body: b }); return { version: r.headers.get("x-v") }; } }; }`;
const built = await esbuild.build({ absWorkingDir: root, entryPoints: ["src/main.js"], bundle: true, format: "esm", write: false, external: ["html2canvas"],
  plugins: [{ name: "fake", setup(b) { b.onLoad({ filter: /src[\\/]sources\.js$/ }, () => ({ contents: fake })); } }] });
let onPut = null;
const server = http.createServer(async (q, r) => {
  const u = new URL(q.url, "http://x");
  if (u.pathname === "/od") {
    const p = u.searchParams.get("p");
    if (!files[p]) return r.writeHead(404).end();
    if (q.method === "PUT") { const c = []; for await (const x of q) c.push(x); if (onPut) await onPut(); files[p] = Buffer.concat(c); ver[p] = (ver[p] || 1) + 1; return r.writeHead(200, { "x-v": String(ver[p]) }).end(); }
    return r.writeHead(200, { "x-v": String((ver[p] ||= 1)) }).end(files[p]);
  }
  if (u.pathname === "/app.js") return r.writeHead(200, { "content-type": "text/javascript" }).end(built.outputFiles[0].contents);
  const f = u.pathname === "/" ? "index.html" : u.pathname === "/app.css" ? "src/app.css" : "public" + u.pathname;
  try { const d = fs.readFileSync(path.join(root, f)); r.writeHead(200, { "content-type": f.endsWith("html") ? "text/html" : f.endsWith("css") ? "text/css" : "application/octet-stream" }).end(d); } catch { r.writeHead(404).end(); }
}).listen(0, "127.0.0.1");
await new Promise(res => server.once("listening", res));
const browser = await chromium.launch();
const errors = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, timezoneId: "Asia/Seoul", locale: "ko-KR" });
  await ctx.route(/fonts\.|cdn\./, r => r.abort());
  const page = await ctx.newPage();
  page.on("pageerror", e => errors.push(e.message)); page.on("dialog", d => d.accept());
  await page.clock.setFixedTime(new Date("2026-12-31T22:00:00+09:00"));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const title = () => page.locator(".daytitle h2").textContent();
  const shot = async n => { if (shots) await page.screenshot({ path: path.join(shots, n + ".png") }); };
  const setPath = async p => { await page.click("#openSettings"); await page.fill("#pathIn", p); await page.click("#pathSave"); await page.waitForFunction(l => document.querySelector("#sync")?.textContent.includes(l) || /저장 안 한/.test(document.querySelector("#sync")?.textContent), p.split("/")[1]); await page.waitForTimeout(200); };
  const read = async (y, iso) => (await readMonth(await openWorkbook(JSZip, files[`부동산/${y} 목실감.xlsx`]), +iso.slice(5, 7))).find(d => d.date === iso);
  const save = async () => { await page.click("#saveBtn"); await page.waitForFunction(() => /저장됨/.test(document.querySelector("#sync").textContent) || document.querySelector(".sync.err") || /저장 안 한/.test(document.querySelector("#sync").textContent)); await page.waitForTimeout(200); };

  await page.waitForSelector(".daytitle");
  assert.equal(await title(), "12월 31일 (목)");
  await page.fill('[data-g="0"]', "2026 마지막 감사");
  ok("12/31(목) 화면, 저장 안 한 기록 남김");

  await page.clock.setFixedTime(new Date("2027-01-01T08:00:00+09:00"));
  await page.reload(); await page.waitForSelector(".year-note");
  assert.match(await page.locator(".year-note").first().textContent(), /2026년/); await shot("1-new-year-old-file");
  ok("새해에 2026 파일이면 안내가 뜸");

  await setPath("부동산/2027 목실감.xlsx");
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
  onPut = async () => { if (!typed) { typed = true; await page.fill('[data-g="1"]', "저장 중 추가"); } };
  await save(); onPut = null;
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

  await setPath("부동산/2026 목실감.xlsx");
  assert.equal(await page.locator(".savebar").isVisible(), true); await save();
  assert.equal((await read(2026, "2026-12-31")).gratitude[0], "2026 마지막 감사");
  ok("2026 파일로 돌아가면 보관한 기록이 저장됨");
  assert.deepEqual(errors, []); ok("화면 오류 없음");
} finally { await browser.close(); server.close(); }
