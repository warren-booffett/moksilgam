// 앱 업데이트 버튼 테스트: 새 버전을 올리면 버튼이 뜨고, 눌러야 바뀌며, 저장 안 한 기록이 남는지.
// 사용법: node test/app-update.mjs [스크린샷 저장 폴더]
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { makeXlsx, appServer } from "./helpers.mjs";
import { DEFAULT_PATH } from "../src/config.js";
const { chromium } = createRequire(import.meta.url)("playwright");
const ok = m => console.log("✓", m), year = new Date().getFullYear();
const sw = fs.readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
let v = 1;
const server = await appServer({ [DEFAULT_PATH]: await makeXlsx(year, "반성할점") }, {
  // 테스트 서버는 http라서 https 조건만 풀고, 버전을 화면 제목으로 구분
  appJs: js => js.replace('location.protocol !== "https:"', "false") + `\ndocument.documentElement.dataset.v = "${v}";`,
  route: (q, r, u) => u.pathname === "/sw.js" && (r.writeHead(200, { "content-type": "text/javascript" }).end(sw.replace(/mok-shell-v\d+/, "mok-shell-t" + v)), true),
});
const browser = await chromium.launch(), errors = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage(); page.setDefaultTimeout(10000); let dialogs = 0;
  page.on("pageerror", e => errors.push(e.message)); page.on("dialog", d => { dialogs++; d.accept(); });
  const ver = () => page.evaluate(() => document.documentElement.dataset.v), btn = page.locator("#doUpdate");
  await page.goto(`http://127.0.0.1:${server.address().port}/`); await page.waitForSelector(".daytitle");
  await page.waitForFunction(() => navigator.serviceWorker.controller); await page.waitForTimeout(300);
  assert.equal(await btn.count(), 0); ok("처음 설치할 때는 버튼이 안 뜸");

  v = 2; await page.fill('[data-g="0"]', "저장 전 기록"); await page.focus('[data-g="1"]'); await page.keyboard.type("적는 ");
  await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update())); await btn.waitFor();
  await page.keyboard.type("중"); assert.equal(await page.inputValue('[data-g="1"]'), "적는 중"); assert.equal(await ver(), "1");
  if (process.argv[2]) await page.evaluate(() => scrollTo(0, 0)), await page.screenshot({ path: path.join(process.argv[2], "update.png") });
  ok("새 버전이 오면 버튼이 뜨고, 적던 칸은 그대로");
  await page.click('[data-tab="stats"]'); assert.equal(await btn.count(), 1); await page.click('[data-tab="day"]');

  await btn.click(); await page.waitForFunction(() => document.documentElement.dataset.v === "2"); await page.waitForSelector(".daytitle"); await page.waitForTimeout(300);
  assert.equal(await page.inputValue('[data-g="0"]'), "저장 전 기록"); assert.equal(await page.inputValue('[data-g="1"]'), "적는 중");
  assert.equal(dialogs, 0); assert.equal(await btn.count(), 0); ok("누르면 바로 새 버전으로 바뀌고 저장 안 한 기록도 남음");
  assert.deepEqual(await page.evaluate(() => caches.keys().then(k => k.filter(x => x.startsWith("mok-shell")))), ["mok-shell-t2"]); ok("예전 버전 파일은 정리됨");
  assert.deepEqual(errors, []); ok("화면 오류 없음");
} finally { await browser.close(); server.close(); }
