// 네이버 캘린더 연동 테스트: 가짜 네이버 서버 → 진짜 중계 서버 코드(relay/worker.js) → 앱 화면 → 엑셀까지.
// 사용법: node test/naver-calendar.mjs [스크린샷 저장 폴더]
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import JSZip from "jszip";
import { openWorkbook, readMonth } from "../src/workbook.js";
import { makeXlsx, appServer } from "./helpers.mjs";
import worker from "../../relay/worker.js";
const { chromium } = createRequire(import.meta.url)("playwright");
const shots = process.argv[2], ok = m => console.log("✓", m);

/* 가짜 네이버: 캘린더 2개 + 할 일 목록 1개 */
const NAVER = "https://caldav.calendar.naver.com", env = { NAVER_ID: "tester", NAVER_APP_PASSWORD: "APPPW", RELAY_KEY: "relay-key-1234567890" };
const vevent = (start, title, memo, extra = "") => `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART${start}\r\nSUMMARY:${title}\r\n${memo == null ? "" : `DESCRIPTION:${memo}\r\n`}${extra}END:VEVENT\r\nEND:VCALENDAR\r\n`;
let events = [], reject = false, dataless = false; const calls = [];
const x = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
globalThis.fetch = async (url, o) => {
  const u = new URL(url); calls.push(`${o.method} ${u.pathname}`);
  assert.equal(u.origin, NAVER); assert.equal(o.headers.Authorization, "Basic " + Buffer.from("tester:APPPW").toString("base64"));
  if (reject) return new Response("", { status: 401 });
  const ms = b => new Response(`<?xml version="1.0"?><D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${b}</D:multistatus>`, { status: 207 });
  if (u.pathname === "/") return ms(`<D:response><D:href>/</D:href><D:propstat><D:prop><D:current-user-principal><D:href>/principals/users/tester</D:href></D:current-user-principal></D:prop></D:propstat></D:response>`);
  if (u.pathname.startsWith("/principals")) return ms(`<D:response><D:href>/p</D:href><D:propstat><D:prop><C:calendar-home-set><D:href>/caldav/tester/</D:href></C:calendar-home-set></D:prop></D:propstat></D:response>`);
  if (u.pathname === "/caldav/tester/") return ms([["", ""], ["a/", "VEVENT"], ["b/", "VEVENT"], ["todo/", "VTODO"]].map(([p, c]) => `<D:response><D:href>/caldav/tester/${p}</D:href><D:propstat><D:prop><D:resourcetype><D:collection/>${c ? "<C:calendar/>" : ""}</D:resourcetype>${c ? `<C:supported-calendar-component-set><C:comp name="${c}"/></C:supported-calendar-component-set>` : ""}</D:prop></D:propstat></D:response>`).join(""));
  if (u.pathname.endsWith("/b/")) return ms("");
  assert.equal(o.method, "REPORT"); assert.ok(u.pathname.endsWith("/a/"), "할 일 목록은 읽지 않음");
  const multi = o.body.includes("calendar-multiget");
  return ms(events.map((e, i) => `<D:response><D:href>/caldav/tester/a/${i}.ics</D:href><D:propstat><D:prop>${dataless && !multi ? "<C:calendar-data />" : `<C:calendar-data content-type="text/calendar">${x(e)}</C:calendar-data>`}</D:prop></D:propstat></D:response>`).join(""));
};
const call = async (q, key = env.RELAY_KEY, origin, e = env) => { const r = await worker.fetch(new Request("https://relay.test" + q, { headers: { Authorization: "Bearer " + key, ...(origin ? { Origin: origin } : {}) } }), e); return { status: r.status, headers: r.headers, body: await r.json() }; };
const RANGE = "/gratitude?from=2026-11-27&to=2026-12-28";

/* 1) 중계 서버 */
events = [
  vevent(";VALUE=DATE:20261228", "감사일기", "1. 가족과 저녁 & <국밥>\\n2. 임장을 무사히\\, 마쳐서\\n   감사\\n3. 3시간 푹 잤다"),
  vevent(";TZID=Asia/Seoul:20261227T230000", "감사 일기", "1) 접힌 줄이 이어\r\n 져도 읽힘", "BEGIN:VALARM\r\nDESCRIPTION:1. 알림 문구\r\nEND:VALARM\r\n"),
  vevent(":20261225T160000Z", "감사일기", "1. 한국 시간으로는 26일"),
  vevent(";VALUE=DATE:20261224", "감사일기", "번호 없이 적음"),
  vevent(";VALUE=DATE:20261228", "병원 예약", "1. 비밀 메모"),
  vevent(";VALUE=DATE:20261201", "감사일기", "1. 취소됨", "STATUS:CANCELLED\r\n"),
  vevent(";VALUE=DATE:20261101", "감사일기", "1. 범위 밖"),
];
const want = [
  { date: "2026-12-24", items: [], unnumbered: true },
  { date: "2026-12-26", items: ["한국 시간으로는 26일"], unnumbered: false },
  { date: "2026-12-27", items: ["접힌 줄이 이어져도 읽힘"], unnumbered: false },
  { date: "2026-12-28", items: ["가족과 저녁 & <국밥>", "임장을 무사히, 마쳐서 감사", "3시간 푹 잤다"], unnumbered: false },
];
let r = await call(RANGE);
assert.equal(r.status, 200, r.body.error); assert.deepEqual(r.body.days, want); assert.ok(!JSON.stringify(r.body).includes("비밀"));
dataless = true; assert.deepEqual((await call(RANGE)).body.days, want); dataless = false;
ok("감사일기 일정의 메모만 번호대로 읽음 (한국 시간, 줄 이어짐, 다른 일정 제외)");
calls.length = 0;
assert.equal((await call(RANGE, "wrong")).status, 401); assert.equal((await call(RANGE, "", null, { ...env, RELAY_KEY: "" })).status, 500);
assert.equal((await call("/gratitude?from=2020-01-01&to=2026-12-28")).status, 400); assert.equal(calls.length, 0);
assert.equal((await call(RANGE, env.RELAY_KEY, "https://warren-booffett.github.io")).headers.get("Access-Control-Allow-Origin"), "https://warren-booffett.github.io");
assert.equal((await call(RANGE, env.RELAY_KEY, "https://evil.example")).headers.get("Access-Control-Allow-Origin"), null);
reject = true; r = await call(RANGE); reject = false; assert.equal(r.status, 502); assert.match(r.body.error, /애플리케이션 비밀번호/);
ok("접속 키가 틀리면 네이버에 가지 않음, 목실감 주소만 허용, 로그인 거절 안내");

/* 2) 앱: 합성 엑셀은 감사일기 칸이 하루 2개 */
const FILE = "부동산/2026 목실감.xlsx", files = { [FILE]: await makeXlsx(2026, "반성할점") };
let puts = 0;
const hooks = { onPut: () => { puts++; }, route: async (q, res, u) => {
  if (u.pathname !== "/gratitude") return false;
  const a = await worker.fetch(new Request("https://relay.test" + u.pathname + u.search, { headers: { Authorization: q.headers.authorization || "" } }), env);
  res.writeHead(a.status, { "content-type": "application/json" }).end(await a.text()); return true;
} };
const server = await appServer(files, hooks), base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch(), errors = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, timezoneId: "Asia/Seoul", locale: "ko-KR" });
  await ctx.route(/fonts\.|cdn\./, x => x.abort());
  const page = await ctx.newPage();
  page.on("pageerror", e => errors.push(e.message)); page.on("dialog", d => d.accept());
  await page.clock.setFixedTime(new Date("2026-12-28T22:00:00+09:00"));
  await page.addInitScript(() => { if (!localStorage["mok.routines"]) localStorage["mok.routines"] = JSON.stringify([{ name: "독서", goal: 60, slot: 1 }]); });
  const shot = async n => { if (shots) await page.screenshot({ path: path.join(shots, n + ".png") }); };
  const read = async iso => (await readMonth(await openWorkbook(JSZip, files[FILE]), +iso.slice(5, 7))).find(d => d.date === iso);
  const g = i => page.inputValue(`[data-g="${i}"]`);
  const open = async () => { await page.goto(base); await page.waitForSelector(".daytitle"); await page.waitForTimeout(900); };
  const waitPut = async n => { for (let i = 0; i < 50 && puts < n; i++) await page.waitForTimeout(100); assert.equal(puts, n); await page.waitForTimeout(400); };

  await open(); await page.click("#openSettings");
  await page.fill("#calUrl", base); await page.fill("#calKey", "wrong-key"); await page.click("#calSave");
  await page.waitForFunction(() => /맞지 않아요/.test(document.querySelector("#calMsg").textContent)); await page.locator("#calSave").scrollIntoViewIfNeeded(); await shot("cal-1-settings");
  await page.fill("#calKey", env.RELAY_KEY); await page.click("#calSave"); await waitPut(1);
  assert.equal(await g(0), "가족과 저녁 & <국밥>"); assert.equal(await g(1), "임장을 무사히, 마쳐서 감사");
  assert.match(await page.locator(".cal-note").textContent(), /1개는 넣지 못했어요/); await page.locator(".cal-note").scrollIntoViewIfNeeded(); await shot("cal-2-day");
  assert.deepEqual((await read("2026-12-28")).gratitude, ["가족과 저녁 & <국밥>", "임장을 무사히, 마쳐서 감사"]);
  assert.equal((await read("2026-12-27")).gratitude[0], "접힌 줄이 이어져도 읽힘");
  assert.ok((await read("2026-12-28")).tasks.every(t => !t.name)); assert.equal(await page.locator(".task-name").evaluateAll(e => e.some(t => t.value === "독서")), true);
  assert.equal(await page.locator(".savebar").isHidden(), true);
  ok("설정에서 연결하면 빈칸에 채워지고 엑셀에 자동 저장 (루틴은 멋대로 저장 안 함, 칸 넘침 안내)");

  await open(); assert.equal(puts, 1); ok("다시 켜도 바뀐 게 없으면 저장하지 않음");

  await page.fill('[data-g="1"]', ""); await page.click("#saveBtn"); await waitPut(2);
  await open(); assert.equal(puts, 2); assert.equal(await g(1), ""); ok("앱에서 지운 감사일기는 다시 살아나지 않음");

  events = [vevent(";VALUE=DATE:20261228", "감사일기", "1. 캘린더에서 고침\\n2. 새로 적음")];
  await open(); await waitPut(3); assert.equal(await g(0), "가족과 저녁 & <국밥>"); assert.equal(await g(1), "새로 적음"); ok("이미 적힌 칸은 안 덮어쓰고 빈칸만 채움");

  // 직접 적다 만 기록이 있으면 자동 저장하지 않음
  await page.click('[data-date="2026-12-27"]'); await page.fill('[data-g="1"]', "직접 적는 중"); await page.locator('[data-g="1"]').blur();
  events.push(vevent(";VALUE=DATE:20261230", "감사일기", "1. 미래"), vevent(";VALUE=DATE:20261226", "감사일기", "2. 둘째"));
  await open(); assert.equal(puts, 3); assert.match(await page.locator("#saveBtn").textContent(), /\(2\)/);
  await page.click("#saveBtn"); await waitPut(4);
  assert.deepEqual((await read("2026-12-27")).gratitude, ["접힌 줄이 이어져도 읽힘", "직접 적는 중"]); assert.deepEqual((await read("2026-12-26")).gratitude, ["한국 시간으로는 26일", "둘째"]);
  assert.equal((await read("2026-12-30")).gratitude[0], ""); ok("적다 만 기록이 있으면 저장 버튼에 맡김");

  // 자동 저장 도중에 같은 날을 적기 시작해도 양쪽 다 보존
  events = [vevent(";VALUE=DATE:20261220", "감사일기", "1. 자동")]; let typed = false;
  hooks.onPut = async () => { puts++; if (!typed) { typed = true; await page.click('[data-date="2026-12-28"]'); await page.focus('.task [data-f="name"]'); await page.keyboard.type("abc"); } };
  await open(); await waitPut(5);
  assert.equal(await page.evaluate(() => document.activeElement.value), "abc"); await page.evaluate(() => document.activeElement.blur()); await page.waitForTimeout(800);
  assert.equal((await read("2026-12-20")).gratitude[0], "자동"); assert.match(await page.locator("#saveBtn").textContent(), /\(1\)/);
  await page.click("#saveBtn"); await waitPut(6);
  const d = await read("2026-12-28"); assert.equal(d.tasks[0].name, "abc"); assert.deepEqual(d.gratitude, ["가족과 저녁 & <국밥>", "새로 적음"]);
  ok("자동 저장 중에 적던 내용과 커서가 유지됨");

  reject = true; await open(); assert.match(await page.locator(".cal-note").textContent(), /로그인이 거절/); reject = false;
  ok("네이버 연결이 안 되면 화면에 안내");
  assert.deepEqual(errors, []); ok("화면 오류 없음");
} finally { await browser.close(); server.close(); }
