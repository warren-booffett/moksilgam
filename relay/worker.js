// 네이버 캘린더 → 목실감 중계 서버 (Cloudflare Worker). 이 파일 전체를 Worker 편집 화면에 붙여넣으면 됨.
// 제목이 '감사일기'인 일정의 메모만 골라 돌려줌. 캘린더를 고치거나 지우지 않고, 다른 일정 내용은 내보내지 않음.
// 비밀값(Settings → Variables and Secrets, 종류는 Secret):
//   NAVER_ID            네이버 아이디 (@naver.com 빼고)
//   NAVER_APP_PASSWORD  네이버 2단계 인증의 애플리케이션 비밀번호
//   RELAY_KEY           목실감 앱과 맞출 접속 키 (16자 이상, 직접 정함)
const HOST = "https://caldav.calendar.naver.com";
const APP_ORIGINS = ["https://warren-booffett.github.io"];
const TITLE = "감사일기";
const MAX_DAYS = 62;

export default {
  async fetch(req, env) {
    const url = new URL(req.url), origin = req.headers.get("Origin");
    const cors = APP_ORIGINS.includes(origin)
      ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "Authorization", "Access-Control-Allow-Methods": "GET", "Access-Control-Max-Age": "86400", Vary: "Origin" }
      : { Vary: "Origin" };
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "GET") return json(405, { error: "GET만 받아요" });
    if (url.pathname === "/") return new Response(PAGE, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    if (url.pathname !== "/gratitude") return json(404, { error: "없는 주소예요" });

    const missing = ["NAVER_ID", "NAVER_APP_PASSWORD", "RELAY_KEY"].filter(k => !env[k]?.trim());
    if (missing.length) return json(500, { error: `Cloudflare에 비밀값이 없어요: ${missing.join(", ")}` });
    if (env.RELAY_KEY.trim().length < 16) return json(500, { error: "RELAY_KEY를 16자 이상으로 정해 주세요" });
    const given = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
    if (!(await sameText(given, env.RELAY_KEY.trim()))) return json(401, { error: "접속 키가 맞지 않아요" });

    const from = url.searchParams.get("from"), to = url.searchParams.get("to");
    if (!isDate(from) || !isDate(to) || from > to || (Date.parse(to) - Date.parse(from)) / 864e5 > MAX_DAYS) return json(400, { error: "날짜 범위가 올바르지 않아요" });
    try { return json(200, await gratitude(env, from, to)); }
    catch (e) { return json(e.status || 502, { error: e.message || "네이버 캘린더를 읽지 못했어요" }); }
  },
};

const isDate = s => /^\d{4}-\d\d-\d\d$/.test(s || "") && !isNaN(Date.parse(s));
const fail = (msg, status = 502) => Object.assign(new Error(msg), { status });
async function sameText(a, b) {
  const h = async s => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([h(a), h(b)]);
  return x.reduce((d, v, i) => d | (v ^ y[i]), 0) === 0;
}

/* ---------- 네이버 캘린더(CalDAV) 읽기 ---------- */
async function dav(env, method, href, depth, body) {
  const auth = "Basic " + btoa(String.fromCharCode(...new TextEncoder().encode(`${env.NAVER_ID.trim()}:${env.NAVER_APP_PASSWORD.trim()}`)));
  let target = new URL(href, HOST);
  for (let hop = 0; hop < 4; hop++) {
    if (target.origin !== HOST) throw fail("네이버가 다른 서버를 안내해서 멈췄어요"); // 비밀번호는 네이버 캘린더 서버에만 보냄
    const res = await fetch(target.href, { method, redirect: "manual", body: '<?xml version="1.0" encoding="utf-8"?>' + body, headers: { Authorization: auth, Depth: String(depth), "Content-Type": "application/xml; charset=utf-8" } });
    if (res.status >= 300 && res.status < 400 && res.headers.get("Location")) { target = new URL(res.headers.get("Location"), target); continue; }
    if (res.status === 401) throw fail("네이버 로그인이 거절됐어요. 아이디와 애플리케이션 비밀번호, 네이버의 해외 로그인 차단 설정을 확인해 주세요");
    if (!res.ok) throw fail(`네이버 캘린더가 오류를 돌려줬어요 (${method} ${res.status})`);
    return res.text();
  }
  throw fail("네이버 캘린더 주소를 찾지 못했어요");
}
// XML에서 이름공간 접두어(d:, C: …)에 상관없이 태그 안쪽을 꺼냄
const tags = (xml, name) => [...xml.matchAll(new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</(?:[\\w-]+:)?${name}\\s*>)`, "g"))].map(m => m[1] ?? "");
const plain = s => {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(s);
  if (cdata) return cdata[1];
  return s.replace(/&#x([\da-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
};
const hrefIn = (xml, name) => { const t = tags(xml, name)[0]; const h = t && tags(t, "href")[0]; return h ? plain(h).trim() : null; };
const NS = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"';

async function calendars(env) {
  const me = await dav(env, "PROPFIND", "/", 0, `<d:propfind ${NS}><d:prop><d:current-user-principal/></d:prop></d:propfind>`);
  const principal = hrefIn(me, "current-user-principal") || `/principals/users/${encodeURIComponent(env.NAVER_ID.trim())}`;
  const home = hrefIn(await dav(env, "PROPFIND", principal, 0, `<d:propfind ${NS}><d:prop><c:calendar-home-set/></d:prop></d:propfind>`), "calendar-home-set");
  if (!home) throw fail("네이버 캘린더 목록 주소를 찾지 못했어요");
  const list = await dav(env, "PROPFIND", home, 1, `<d:propfind ${NS}><d:prop><d:resourcetype/><c:supported-calendar-component-set/></d:prop></d:propfind>`);
  return tags(list, "response").filter(r => {
    const comps = tags(r, "supported-calendar-component-set")[0];
    return /<(?:[\w-]+:)?calendar[\s/>]/.test(tags(r, "resourcetype")[0] || "") && (!comps || /VEVENT/.test(comps)); // 할 일 전용 목록은 제외
  }).map(r => plain(tags(r, "href")[0]).trim());
}
const stamp = (iso, addDays) => new Date(Date.parse(iso) + addDays * 864e5).toISOString().slice(0, 10).replace(/-/g, "") + "T000000Z";
async function eventsIn(env, cal, from, to) {
  // 시간대 차이를 감안해 하루씩 넉넉히 받고, 날짜는 아래에서 한국 시간으로 다시 거름
  const xml = await dav(env, "REPORT", cal, 1, `<c:calendar-query ${NS}><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${stamp(from, -1)}" end="${stamp(to, 2)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`);
  const out = [], need = [];
  for (const r of tags(xml, "response")) {
    const data = tags(r, "calendar-data")[0];
    if (data?.trim()) out.push(plain(data)); else if (tags(r, "href")[0]) need.push(tags(r, "href")[0].trim());
  }
  // 목록만 주고 내용을 안 준 경우 한 번 더 요청
  for (let i = 0; i < need.length; i += 50) {
    const more = await dav(env, "REPORT", cal, 1, `<c:calendar-multiget ${NS}><d:prop><c:calendar-data/></d:prop>${need.slice(i, i + 50).map(h => `<d:href>${h}</d:href>`).join("")}</c:calendar-multiget>`);
    out.push(...tags(more, "calendar-data").filter(d => d.trim()).map(plain));
  }
  return out;
}

/* ---------- 일정 해석 ---------- */
function parseEvents(ics) {
  const events = [], stack = [];
  let ev = null;
  for (const line of ics.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n")) {
    const m = /^([\w-]+)((?:;(?:"[^"]*"|[^":])*)?):(.*)$/.exec(line);
    if (!m) continue;
    const [, name, , value] = m, key = name.toUpperCase();
    if (key === "BEGIN") { stack.push(value.trim().toUpperCase()); if (stack.at(-1) === "VEVENT") ev = {}; continue; }
    if (key === "END") { if (stack.pop() === "VEVENT" && ev) { events.push(ev); ev = null; } continue; }
    if (!ev || stack.at(-1) !== "VEVENT") continue; // 알림(VALARM) 안의 설명은 메모가 아님
    if (key === "SUMMARY") ev.title = unescapeText(value);
    else if (key === "DESCRIPTION") ev.memo = unescapeText(value);
    else if (key === "STATUS") ev.cancelled = /CANCELLED/i.test(value);
    else if (key === "DTSTART") ev.date = koreanDate(value.trim());
  }
  return events;
}
const unescapeText = s => s.replace(/\\([nN\\,;])/g, (_, c) => (/n/i.test(c) ? "\n" : c));
function koreanDate(v) {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/.exec(v);
  if (!m) return null;
  if (!m[7]) return `${m[1]}-${m[2]}-${m[3]}`;
  return new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4] + 9, +m[5])).toISOString().slice(0, 10);
}
// "1. … 2. … 3. …" 메모 → 번호 자리에 맞춘 배열. 번호 없이 이어지는 줄은 앞 번호에 붙임
function parseMemo(memo) {
  const items = [];
  let at = -1;
  for (const raw of (memo || "").replace(/<br\s*\/?>/gi, "\n").split("\n")) {
    const line = raw.replace(/\u00a0/g, " ").trim();
    const m = /^(\d{1,2})[.)](?:\s+|(?!\d))(.*)$/.exec(line);
    if (m && +m[1] >= 1) { at = +m[1] - 1; items[at] = items[at] ? `${items[at]} ${m[2].trim()}`.trim() : m[2].trim(); }
    else if (line && at >= 0) items[at] = `${items[at]} ${line}`.trim();
  }
  return Array.from(items, x => x || "");
}
async function gratitude(env, from, to) {
  const cals = await calendars(env);
  if (!cals.length) throw fail("네이버 캘린더를 하나도 찾지 못했어요");
  const got = await Promise.allSettled(cals.map(c => eventsIn(env, c, from, to)));
  if (got.every(g => g.status === "rejected")) throw got[0].reason;
  const days = {};
  for (const ev of got.flatMap(g => (g.status === "fulfilled" ? g.value : [])).flatMap(parseEvents)) {
    if (ev.cancelled || !ev.date || ev.date < from || ev.date > to) continue;
    if ((ev.title || "").normalize("NFC").replace(/\s/g, "") !== TITLE) continue;
    const items = parseMemo(ev.memo), day = (days[ev.date] ||= { date: ev.date, items: [], unnumbered: false });
    if (!items.some(Boolean) && ev.memo?.trim()) day.unnumbered = true; // 메모는 있는데 1. 2. 3. 양식이 아님
    items.forEach((t, i) => { if (!day.items[i]) day.items[i] = t; });
  }
  return { days: Object.values(days).map(d => ({ ...d, items: Array.from(d.items, x => x || "") })).sort((a, b) => a.date.localeCompare(b.date)), calendars: cals.length, failed: got.filter(g => g.status === "rejected").length };
}

/* ---------- 확인용 화면: Worker 주소를 브라우저로 열면 나옴 ---------- */
const PAGE = `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>목실감 중계 서버 확인</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:560px;margin:32px auto;padding:0 16px;color:#222}input,button{font:inherit;padding:10px;width:100%;box-sizing:border-box;margin-top:8px}pre{white-space:pre-wrap;background:#f4f4f2;padding:12px;border-radius:8px}</style>
<h1 style="font-size:20px">네이버 캘린더 감사일기 확인</h1><p>RELAY_KEY로 정한 접속 키를 넣으면 최근 31일의 감사일기 일정을 읽어봅니다.</p>
<form id="f"><input id="k" type="password" autocomplete="off" aria-label="접속 키" placeholder="접속 키"><button>확인</button></form><pre id="o" role="status" hidden></pre>
<script>
const day = n => new Date(Date.now() + 9 * 36e5 - n * 864e5).toISOString().slice(0, 10);
f.onsubmit = async e => {
  e.preventDefault(); o.hidden = false; o.textContent = "읽는 중…";
  try {
    const r = await fetch("/gratitude?from=" + day(31) + "&to=" + day(0), { headers: { Authorization: "Bearer " + k.value.trim() } }), d = await r.json();
    o.textContent = !r.ok ? "실패: " + d.error : !d.days.length ? "연결은 됐지만 최근 31일에 '감사일기' 일정이 없어요. (캘린더 " + d.calendars + "개 확인)"
      : "성공!\\n\\n" + d.days.map(x => x.date + "\\n" + (x.items.some(Boolean) ? x.items.map((t, i) => (i + 1) + ". " + t).join("\\n") : x.unnumbered ? "(메모가 1. 2. 3. 양식이 아니에요)" : "(메모가 비어 있어요)")).join("\\n\\n");
  } catch (err) { o.textContent = "실패: 접속 키에 쓸 수 없는 글자가 있거나 연결이 안 됐어요"; }
};
</script></html>`;
