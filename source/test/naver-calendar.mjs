// 네이버 캘린더 연동 테스트: 가짜 네이버 서버 → 진짜 중계 서버 코드(relay/worker.js) → 앱 화면 → 엑셀까지.
// 사용법: node test/naver-calendar.mjs [스크린샷 저장 폴더]
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import JSZip from "jszip";
import { openWorkbook, readMonth, writeDay, saveWorkbook } from "../src/workbook.js";
import { makeXlsx, appServer } from "./helpers.mjs";
import worker from "../../relay/worker.js";
import { DEFAULT_PATH } from "../src/config.js";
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
const FILE = DEFAULT_PATH, files = { [FILE]: await makeXlsx(2026, "반성할점") };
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
  const open = async () => { await page.goto(base); await page.waitForSelector(".daytitle"); await page.waitForFunction(() => document.querySelector(".sync.ok, .sync.dirty")); };
  const waitPut = async n => { for (let i = 0; i < 50 && puts < n; i++) await page.waitForTimeout(100); assert.equal(puts, n); await page.waitForTimeout(300); };
  const pick = async (...isos) => { await page.click("#openSync"); await page.click('[data-sq="clear"]'); for (const k of isos) await page.click(`[data-spick="${k}"]`); };
  const go = () => page.click("[data-sgo]"), review = () => page.waitForSelector("[data-sback]");
  const type = async (i, t) => { await page.fill(`[data-g="${i}"]`, t); await page.click("#saveBtn"); };

  await open(); calls.length = 0; await page.click("#openSync"); // 연결 전이면 설정으로 안내
  await page.fill("#calUrl", base); await page.fill("#calKey", "wrong-key"); await page.click("#calSave");
  await page.waitForFunction(() => /맞지 않아요/.test(document.querySelector("#calMsg").textContent));
  await page.fill("#calKey", env.RELAY_KEY); await page.click("#calSave"); await page.waitForSelector(".overlay", { state: "detached" });
  calls.length = 0; await open(); await page.waitForTimeout(500);
  assert.equal(calls.length, 0); assert.equal(puts, 0); ok("연결 뒤에도 앱을 켤 때는 네이버에서 가져오지 않음");

  // 여러 날짜 선택. 27일은 이미 같음, 25일은 일정 없음, 24일은 양식 아님
  await pick("2026-12-24", "2026-12-25", "2026-12-27", "2026-12-28"); await shot("sync-1-pick");
  assert.match(await page.locator("[data-sgo]").textContent(), /4일/); await go(); await review();
  const body = await page.locator(".sheet-modal").textContent();
  assert.match(body, /12월 25일 \(금\)\s*네이버 캘린더에 '감사일기' 일정이 없어요/); assert.match(body, /양식이 아니라서/); assert.match(body, /칸이 2개라서 1개는/); await shot("sync-2-result");
  await page.click("[data-sapply]"); await waitPut(1);
  assert.deepEqual((await read("2026-12-28")).gratitude, ["가족과 저녁 & <국밥>", "임장을 무사히, 마쳐서 감사"]); assert.equal((await read("2026-12-27")).gratitude[0], "접힌 줄이 이어져도 읽힘");
  assert.equal((await read("2026-12-26")).gratitude[0], "");
  assert.ok((await read("2026-12-28")).tasks.every(t => !t.name)); assert.equal(await page.locator(".task-name").evaluateAll(e => e.some(t => t.value === "독서")), true);
  ok("고른 날짜만 동기화되고 엑셀에 저장 (일정 없음·양식 아님·칸 넘침 안내, 루틴은 저장 안 함)");

  await pick("2026-12-26"); await go(); await waitPut(2); assert.equal(await page.locator(".overlay").count(), 0);
  assert.equal((await read("2026-12-26")).gratitude[0], "한국 시간으로는 26일"); ok("물어볼 것이 없으면 바로 저장");

  await pick("2026-12-27"); await go(); await review(); assert.match(await page.locator(".sheet-modal").textContent(), /이미 같은 내용/);
  assert.equal(await page.locator("[data-sapply]").count(), 0); await page.click(".head [data-x]"); ok("이미 같으면 저장하지 않음");

  // 겹치면 물어봄
  events = [vevent(";VALUE=DATE:20261228", "감사일기", "1. 네이버 28 하나\\n2. 네이버 28 둘"), vevent(";VALUE=DATE:20261227", "감사일기", "1. 네이버 27 하나\\n2. 네이버 27 둘")];
  await pick("2026-12-27", "2026-12-28"); await go(); await review();
  assert.equal(await page.locator("[data-sapply]").isDisabled(), true);
  await page.click('[data-iso="2026-12-27"][data-choose="keep"]'); assert.match(await page.locator("[data-sapply]").textContent(), /1일 더/);
  await page.click('[data-iso="2026-12-28"][data-choose="naver"]'); await shot("sync-3-ask"); await page.click("[data-sapply]"); await waitPut(3);
  assert.deepEqual((await read("2026-12-27")).gratitude, ["접힌 줄이 이어져도 읽힘", "네이버 27 둘"]); assert.deepEqual((await read("2026-12-28")).gratitude, ["네이버 28 하나", "네이버 28 둘"]);
  ok("겹치는 날마다 기존 유지 / 네이버 캘린더로 선택한 대로 저장");

  await type(0, "내가 고침"); await waitPut(4);
  await pick("2026-12-27", "2026-12-28"); await go(); await review(); await page.click('[data-all="keep"]'); await page.click("[data-sapply]"); await page.waitForTimeout(400);
  assert.equal(puts, 4); assert.equal(await g(0), "내가 고침"); ok("모두 기존 유지를 고르면 아무것도 바꾸지 않음");

  // 저장 안 한 기록 위에 동기화해도 다른 칸은 보존
  await page.fill('.task[data-i="0"] [data-f="name"]', "임장"); await page.locator('.task[data-i="0"] [data-f="name"]').blur();
  await pick("2026-12-28"); await go(); await review(); await page.click('[data-choose="naver"]'); await page.click("[data-sapply]"); await waitPut(5);
  const d = await read("2026-12-28"); assert.equal(d.tasks[0].name, "임장"); assert.deepEqual(d.gratitude, ["네이버 28 하나", "네이버 28 둘"]); ok("적고 있던 목표도 함께 보존");

  // 고르는 사이에 PC에서 그 칸을 바꿨으면 덮어쓰지 않음
  events = [vevent(";VALUE=DATE:20261228", "감사일기", "1. 새 네이버")];
  await pick("2026-12-28"); await go(); await review(); await page.click('[data-choose="naver"]');
  const wb = await openWorkbook(JSZip, files[FILE]), day = (await readMonth(wb, 12)).find(x => x.date === "2026-12-28");
  await writeDay(wb, day, { gratitude: ["PC에서 고침", "네이버 28 둘"] }); files[FILE] = Buffer.from(await saveWorkbook(wb));
  await page.click("[data-sapply]"); await waitPut(6); assert.equal((await read("2026-12-28")).gratitude[0], "PC에서 고침"); ok("그사이 엑셀에서 바뀐 칸은 지킴");

  // 두 달 넘게 떨어진 날짜도 한 번에
  events = [vevent(";VALUE=DATE:20260301", "감사일기", "1. 삼월"), vevent(";VALUE=DATE:20261220", "감사일기", "1. 십이월")];
  await pick("2026-12-20"); for (let m = 12; m > 3; m--) await page.click('[data-smon="-1"]'); await page.click('[data-spick="2026-03-01"]'); await go(); await waitPut(7);
  assert.equal((await read("2026-03-01")).gratitude[0], "삼월"); assert.equal((await read("2026-12-20")).gratitude[0], "십이월"); ok("멀리 떨어진 날짜도 한 번에 동기화");

  reject = true; await pick("2026-12-28"); await go(); await page.waitForFunction(() => /로그인이 거절/.test(document.querySelector(".sheet-modal").textContent)); reject = false; assert.equal(puts, 7);
  ok("네이버 연결이 안 되면 안내하고 고른 날짜 유지");
  assert.deepEqual(errors, []); ok("화면 오류 없음");
} finally { await browser.close(); server.close(); }
