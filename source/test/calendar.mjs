// 달력 검수: 엑셀의 1~12월 날짜가 실제 달력과 맞는지 확인
// 사용법: node test/calendar.mjs <파일.xlsx> <연도>
import fs from "node:fs";
import JSZip from "jszip";
import { openWorkbook, checkCalendar, fileYear } from "../src/workbook.js";

const [src, y] = process.argv.slice(2);
if (!src || !y) { console.error("사용법: node test/calendar.mjs <파일.xlsx> <연도>"); process.exit(2); }
const wb = await openWorkbook(JSZip, fs.readFileSync(src));
const bad = await checkCalendar(wb, +y);
console.log(`파일 연도: ${await fileYear(wb)} · 문제 ${bad.length}건`);
bad.forEach(b => console.log(" -", b));
process.exit(bad.length ? 1 : 0);
