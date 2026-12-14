// Installs the "safe deploy" changes into THIS server's own copy of infra/vps/deploy.sh, in small checked steps.
//
//   cd /opt/jokas/app && git fetch origin deploy-safe-1 && git show FETCH_HEAD:infra/vps/install-deploy-safe.js | node -
//
// It edits the server's file (not replaces it), so anything done only on the server is kept. Every step looks for an exact
// line first; if any line is not found exactly once the whole install stops and NOTHING is changed. Safe to run twice.
//
//   1. one deploy at a time (the lock from deploy-lock-1), if the server does not have it yet
//   2. the memory rules (infra/vps/lib-memory.sh): heap and build workers sized to the memory, refuse a build that cannot fit
//   3. the website build runs at low priority
//   4. next.config.mjs reads the number of build workers from the memory rules
//   5. add-swap.sh is put next to deploy.sh (not run: you run it once yourself)
//
// Test hooks (leave unset on the server): SRC_DIR reads the new files from a folder instead of git, BACKUP_DIR, ROOT_DIR.
"use strict";
const fs = require("fs");
const path = require("path");
const { execSync, spawnSync } = require("child_process");

const ROOT = process.env.ROOT_DIR || process.cwd();
const SRC = process.env.SRC_DIR || "";
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const BACKUP = process.env.BACKUP_DIR || `/opt/jokas/backups/before-deploy-safe-${stamp}`;
const read = (p) => fs.readFileSync(p, "utf8");
const fail = (msg) => { console.error("\nSTOPPED, nothing was changed: " + msg); process.exit(1); };

function fromRepo(file) {
  if (SRC) return read(path.join(SRC, path.basename(file)));
  try { return execSync(`git show FETCH_HEAD:${file}`, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
  catch (e) { return fail(`could not read ${file} from the fetched branch (${String(e.message).split("\n")[0]}). Run git fetch origin deploy-safe-1 first.`); }
}

const deployPath = path.join(ROOT, "infra/vps/deploy.sh");
const nextPath = path.join(ROOT, "apps/web/next.config.mjs");
if (!fs.existsSync(deployPath)) fail(`${deployPath} not found. Run this from /opt/jokas/app.`);
if (!fs.existsSync(nextPath)) fail(`${nextPath} not found.`);

const raw = read(deployPath);
const crlf = raw.includes("\r\n");
let d = crlf ? raw.replace(/\r\n/g, "\n") : raw;
const done = [];
const skipped = [];

function once(label, anchor, replacement) {
  const parts = d.split(anchor);
  if (parts.length !== 2) fail(`step "${label}": expected to find this line exactly once in deploy.sh, found ${parts.length - 1}:\n  ${anchor.split("\n")[0]}`);
  d = parts.join(replacement);
  done.push(label);
}

// 1. one deploy at a time
if (d.includes("flock -n 9")) skipped.push("one deploy at a time (already there)");
else {
  const LOCK = [
    "# ─── One deploy at a time ────────────────────────────────────────────────────",
    "# Two deploys at once wipe each other's build folders (the API's dist/ and Next's .next/): on 2026-12-13 a second",
    "# deploy left the API without its files and the whole system answered \"Server error\" until it was rebuilt by hand.",
    "# flock releases by itself when this script ends, however it ends, so there is never a stale lock to clean up.",
    "# (PM2 is run with this lock's file descriptor closed, below, so a freshly started PM2 daemon cannot hold it.)",
    "LOCK_FILE=\"/opt/jokas/shared/deploy.lock\"",
    "mkdir -p \"$(dirname \"$LOCK_FILE\")\" 2>/dev/null || true",
    "exec 9>\"$LOCK_FILE\"",
    "if command -v flock >/dev/null 2>&1; then",
    "  if ! flock -n 9; then",
    "    echo \"ERROR: another deploy is already running. Wait for it to finish (check with: pgrep -af deploy.sh), then run this again.\"",
    "    exit 1",
    "  fi",
    "else",
    "  echo \"WARNING: flock is not installed, so nothing stops two deploys running at once. Check with pgrep -af deploy.sh before deploying.\"",
    "fi",
    ""
  ].join("\n");
  const logLine = "log() { echo -e \"\\n\\033[1;34m==>\\033[0m $*\"; }";
  once("one deploy at a time: lock", logLine, LOCK + "\n" + logLine);
  once("one deploy at a time: pm2 (own user)", "    pm2 \"$@\"\n", "    pm2 \"$@\" 9>&-\n");
  once("one deploy at a time: pm2 (as root)", "-c \"cd '$REPO_DIR' && pm2 $*\"", "-c \"cd '$REPO_DIR' && pm2 $* 9>&-\"");
}

// 2. memory rules
if (d.includes("deploy_memory_plan")) skipped.push("memory rules (already there)");
else once("memory rules", "export NODE_OPTIONS=\"--max-old-space-size=4096\"", ". \"$REPO_DIR/infra/vps/lib-memory.sh\"\ndeploy_memory_plan || exit 1");

// 3. low priority builds
if (d.includes("$BUILD_PREFIX")) skipped.push("low priority build (already there)");
else once("low priority build", "( pnpm --filter @jokas/web build && pnpm --filter @jokas/storefront build )", "( $BUILD_PREFIX pnpm --filter @jokas/web build && $BUILD_PREFIX pnpm --filter @jokas/storefront build )");

// 4. next.config.mjs
let nextText = read(nextPath);
const nextCrlf = nextText.includes("\r\n");
if (nextCrlf) nextText = nextText.replace(/\r\n/g, "\n");
if (nextText.includes("NEXT_BUILD_CPUS")) skipped.push("Next build workers (already there)");
else {
  const parts = nextText.split("cpus: 2,");
  if (parts.length !== 2) fail("step \"Next build workers\": expected \"cpus: 2,\" exactly once in apps/web/next.config.mjs, found " + (parts.length - 1));
  nextText = parts.join("cpus: Number(process.env.NEXT_BUILD_CPUS) || 2,");
  done.push("Next build workers");
}

// The new files, then a syntax check of the patched deploy.sh BEFORE anything is written over the real one.
const lib = fromRepo("infra/vps/lib-memory.sh");
const swap = fromRepo("infra/vps/add-swap.sh");
const outDeploy = crlf ? d.replace(/\n/g, "\r\n") : d;
const tmp = path.join(require("os").tmpdir(), `deploy-safe-check-${process.pid}.sh`);
fs.writeFileSync(tmp, d);
const check = spawnSync("bash", ["-n", tmp], { encoding: "utf8" });
fs.unlinkSync(tmp);
if (check.status !== 0) fail("the patched deploy.sh did not pass a syntax check:\n" + check.stderr);
const libTmp = tmp + ".lib";
fs.writeFileSync(libTmp, lib);
const libCheck = spawnSync("bash", ["-n", libTmp], { encoding: "utf8" });
fs.unlinkSync(libTmp);
if (libCheck.status !== 0) fail("lib-memory.sh did not pass a syntax check:\n" + libCheck.stderr);

if (done.length === 0 && fs.existsSync(path.join(ROOT, "infra/vps/lib-memory.sh")) && fs.existsSync(path.join(ROOT, "infra/vps/add-swap.sh"))) {
  console.log("Already installed. Nothing to do.");
  process.exit(0);
}

// Back up, then write.
fs.mkdirSync(BACKUP, { recursive: true });
fs.copyFileSync(deployPath, path.join(BACKUP, "deploy.sh"));
fs.copyFileSync(nextPath, path.join(BACKUP, "next.config.mjs"));
if (BACKUP && (!fs.existsSync(path.join(BACKUP, "deploy.sh")) || !fs.existsSync(path.join(BACKUP, "next.config.mjs")))) fail("the backup could not be written.");

fs.writeFileSync(deployPath, outDeploy);
fs.writeFileSync(nextPath, nextCrlf ? nextText.replace(/\n/g, "\r\n") : nextText);
fs.writeFileSync(path.join(ROOT, "infra/vps/lib-memory.sh"), lib, { mode: 0o755 });
fs.writeFileSync(path.join(ROOT, "infra/vps/add-swap.sh"), swap, { mode: 0o755 });

console.log("\nInstalled. Backup of the two edited files: " + BACKUP);
for (const x of done) console.log("  + " + x);
for (const x of skipped) console.log("  = " + x);
console.log("  + infra/vps/lib-memory.sh, infra/vps/add-swap.sh");
console.log("\nNext: run  bash /opt/jokas/app/infra/vps/add-swap.sh  once (it adds swap space if the server has none).");
console.log("Undo: copy deploy.sh and next.config.mjs from the backup folder back to infra/vps/ and apps/web/.");
