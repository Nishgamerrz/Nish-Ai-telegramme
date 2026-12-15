import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const CHECK_DIRS = ["src", "test", "scripts"];

function collectJsFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const st = statSync(fullPath);
    if (st.isDirectory()) {
      results.push(...collectJsFiles(fullPath));
    } else if (entry.endsWith(".js") || entry.endsWith(".mjs")) {
      results.push(fullPath);
    }
  }
  return results;
}

const files = CHECK_DIRS.flatMap((d) => collectJsFiles(join(ROOT, d)));
const errors = [];

const FORBIDDEN_PATTERNS = [
  { regex: /\b(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|mkdirSync|mkdtemp)\s*\(/,
    reason: "Only opt-in business SQLite and its isolated test fixtures may persist data." },
  {
    regex: /child_process[\s\S]{0,120}\bcurl\b/i,
    reason: "Do not invoke curl via subprocess; use native fetch.",
  },
  {
    regex: /\b\d{8,14}:[A-Za-z0-9_-]{30,}\b/,
    reason: "Potential hardcoded Telegram bot token detected.",
  },
];

for (const file of files) {
  const rel = relative(ROOT, file);
  try {
    execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
  } catch (err) {
    errors.push(`Syntax error in ${rel}:\n${err.stderr?.toString() || err.message}`);
  }

  if (rel !== "scripts/lint.js") {
    const source = readFileSync(file, "utf8");
    for (const rule of FORBIDDEN_PATTERNS) {
      // Explicit user opt-in replaced RAM-only policy for business mode; fixture cleans its temp DB.
      if (["test/business.test.js","test/savedFiles.test.js"].includes(rel) && rule.reason.startsWith("Only opt-in")) continue;
      if (rule.regex.test(source)) {
        errors.push(`Policy violation in ${rel}: ${rule.reason}`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error("Lint checks failed:\n" + errors.join("\n\n"));
  process.exit(1);
}

console.log(`Lint passed (${files.length} JavaScript files verified).`);
