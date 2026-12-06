#!/usr/bin/env node
// 1회용 연결 링크(15분) 발급: 이전한 기존 사용자(예: 시드의 관리자)가 처음 Google/Apple을 연결할 때 쓴다.
// 배포 환경에는 개발용 접속이 없으므로, DB에 짧은 세션을 직접 넣고 /api/auth/claim 으로 정식 세션과 바꾼다.
// 토큰 원문은 화면에만 출력하고 DB에는 SHA-256 해시만 넣는다. 링크는 본인에게만 전달하라.
//
//   node tools/auth/mint_login_link.mjs --user <users.id> [--local | --remote] [--origin https://가계부.example]
//
// --local(기본): wrangler 로컬 D1, 링크 주소 기본값 http://localhost:5173
// --remote:      배포 D1(실행 전 확인 질문), --origin 필수
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";

const DB = "budget-tracker";
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const user = opt("--user");
const remote = args.includes("--remote");
const origin = (opt("--origin") ?? (remote ? "" : "http://localhost:5173")).replace(/\/+$/, "");
if (!user || !/^[\w:.-]+$/.test(user) || !origin) {
  console.error("사용법: node tools/auth/mint_login_link.mjs --user <users.id> [--local | --remote --origin https://…]");
  process.exit(2);
}

const where = remote ? "--remote" : "--local";
// 셸을 거치지 않도록 프로젝트의 wrangler를 node로 직접 실행한다(Windows에서 SQL 인자가 쪼개지지 않게)
const require = createRequire(import.meta.url);
const pkg = require.resolve("wrangler/package.json");
const bin = join(dirname(pkg), require(pkg).bin.wrangler);
const wrangler = (sql) => {
  const out = execFileSync(process.execPath, [bin, "d1", "execute", DB, where, "--json", "--command", sql], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  return JSON.parse(out)[0]?.results ?? [];
};

const found = wrangler(`SELECT id, display_name, status FROM users WHERE id='${user}'`);
if (found.length !== 1 || found[0].status !== "ACTIVE") {
  console.error(`활성 사용자 '${user}'를 찾지 못했습니다.`);
  process.exit(1);
}
if (remote) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ans = await rl.question(`배포 DB에 '${found[0].display_name}'의 15분짜리 연결 링크를 만듭니다. 계속할까요? (yes) `);
  rl.close();
  if (ans.trim() !== "yes") process.exit(1);
}

const token = randomBytes(32).toString("base64url");
const hash = createHash("sha256").update(token).digest("hex");
const expires = new Date(Date.now() + 15 * 60_000).toISOString();
wrangler(`INSERT INTO auth_sessions (id, user_id, token_hash, expires_at) VALUES ('${randomUUID()}', '${user}', '${hash}', '${expires}')`);

console.log(`\n${found[0].display_name} 연결 링크 (15분, 1회용, ${expires} 만료):\n`);
console.log(`  ${origin}/api/auth/claim?token=${token}\n`);
console.log("열면 로그인되고 설정 화면으로 갑니다. 거기서 Google 또는 Apple 계정을 연결하세요.");
