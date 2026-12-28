// 테스트 공용: 합성 엑셀 만들기, 가짜 OneDrive를 끼운 앱 서버
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import JSZip from "jszip";
import { colName } from "../src/workbook.js";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const LABELS = ["원씽", "목표1", "목표2", "목표3", "합계", "감사일기", "감사일기", "확언", "잘한점", "아쉬운점"];
// maxWeeks를 5로 주면 6주짜리 달의 마지막 줄이 빠진 잘못된 파일이 됨
export async function makeXlsx(year, last, maxWeeks = 6) {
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
const fake = `
  export const oneDriveConfigured = () => true;
  export const signedInAccount = async () => ({ username: "test" });
  export const signIn = async () => {}, signOut = async () => {}, reauth = async () => false;
  export const localFileSource = () => { throw new Error("안 씀"); };
  export function oneDriveSource(p) { const u = "/od?p=" + encodeURIComponent(p); return { kind: "onedrive", path: p, label: p.split("/").pop(),
    async load() { const r = await fetch(u); if (!r.ok) throw new Error("파일 없음"); return { data: await r.arrayBuffer(), version: r.headers.get("x-v") }; },
    async save(b) { const r = await fetch(u, { method: "PUT", body: b }); return { version: r.headers.get("x-v") }; } }; }`;
// files: 경로 → 엑셀 바이트. hooks.onPut: 저장 직전에 부름, hooks.route: 주소를 직접 처리하면 true, hooks.appJs: 앱 코드를 바꿔서 내보냄
export async function appServer(files, hooks = {}) {
  const ver = {};
  const built = await esbuild.build({ absWorkingDir: root, entryPoints: ["src/main.js"], bundle: true, format: "esm", write: false, external: ["html2canvas"],
    plugins: [{ name: "fake", setup(b) { b.onLoad({ filter: /src[\\/]sources\.js$/ }, () => ({ contents: fake })); } }] });
  const server = http.createServer(async (q, r) => {
    const u = new URL(q.url, "http://x");
    if (u.pathname === "/od") {
      const p = u.searchParams.get("p");
      if (!files[p]) return r.writeHead(404).end();
      if (q.method === "PUT") { const c = []; for await (const x of q) c.push(x); if (hooks.onPut) await hooks.onPut(); files[p] = Buffer.concat(c); ver[p] = (ver[p] || 1) + 1; return r.writeHead(200, { "x-v": String(ver[p]) }).end(); }
      return r.writeHead(200, { "x-v": String((ver[p] ||= 1)) }).end(files[p]);
    }
    if (hooks.route && (await hooks.route(q, r, u))) return;
    if (u.pathname === "/app.js") return r.writeHead(200, { "content-type": "text/javascript" }).end(hooks.appJs ? hooks.appJs(built.outputFiles[0].text) : built.outputFiles[0].contents);
    const f = ["/", "/index.html"].includes(u.pathname) ? "index.html" : u.pathname === "/app.css" ? "src/app.css" : "public" + u.pathname;
    try { const d = fs.readFileSync(path.join(root, f)); r.writeHead(200, { "content-type": f.endsWith("html") ? "text/html" : f.endsWith("css") ? "text/css" : f.endsWith("js") ? "text/javascript" : "application/octet-stream" }).end(d); } catch { r.writeHead(404).end(); }
  }).listen(0, "127.0.0.1");
  await new Promise(res => server.once("listening", res));
  return server;
}
