// 네이버 캘린더 '감사일기' 일정의 메모를 중계 서버(relay/worker.js)에서 받아옴
export function cleanRelayUrl(s) {
  let t = (s || "").trim(); if (!t) return "";
  if (!/^https?:\/\//i.test(t)) t = "https://" + t;
  try { const u = new URL(t); return u.protocol === "https:" || u.hostname === "127.0.0.1" ? u.origin : ""; } catch { return ""; }
}
export async function fetchGratitude({ url, key }, from, to) {
  if (!/^[\x21-\x7e]+$/.test(key || "")) throw new Error("접속 키는 영문·숫자로 넣어 주세요");
  let res, body;
  try {
    res = await fetch(`${url}/gratitude?from=${from}&to=${to}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20000) });
  } catch { throw new Error("중계 서버에 연결하지 못했어요. 주소와 인터넷 연결을 확인해 주세요"); }
  try { body = await res.json(); } catch { throw new Error("중계 서버 주소가 맞는지 확인해 주세요"); }
  if (!res.ok) throw new Error(body.error || `중계 서버 오류 (${res.status})`);
  if (!Array.isArray(body.days)) throw new Error("중계 서버 주소가 맞는지 확인해 주세요");
  // 엑셀 한 칸에 한 줄로 들어가게 줄바꿈·제어문자를 정리
  return body.days.map(d => ({ ...d, items: (d.items || []).map(t => String(t ?? "").replace(/[\x00-\x1f\x7f\s]+/g, " ").trim()) }));
}
