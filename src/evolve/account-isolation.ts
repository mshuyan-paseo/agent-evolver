/**
 * fix-r6-20261211 P11 — isolated agy home for per-account evolution runs.
 * Builds a temp home under privateDir/runner-work, copies the cage-verified recipe
 * (excluding conversations/brain/log/cache/crashes/daemon/updater/presence/
 * persistent_terminals/session-summary DBs/original token), writes the issued agy
 * token file (0600), and injects HOME (+USERPROFILE on Windows) and
 * AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 (P10: without it Windows silently uses the
 * global credential-manager account). After the run, verifies the isolated cli.log
 * actually used the selected account; mismatch/unconfirmable => isolation failure.
 */
import fs from "node:fs";
import path from "node:path";
import type { EvolverPaths } from "../paths.js";
import { runnerWorkRoot } from "./runner-invoke.js";
import type { ProviderCredential } from "./account-provider.js";

const EXCLUDED_NAMES = new Set([
  "conversations", "brain", "log", "cache", "crashes", "daemon", "updater",
  "presence", "persistent_terminals", "conversation_summaries.db", "antigravity-oauth-token",
]);
const STALE_HOME_MS = 24 * 60 * 60 * 1000;

export interface IsolatedHome {
  home: string;
  env: NodeJS.ProcessEnv;
  cleanup: () => void;
}

function copyRecipe(src: string, dst: string): void {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(src, { withFileTypes: true }); } catch { return; }
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of entries) {
    if (EXCLUDED_NAMES.has(entry.name)) continue;
    if (entry.isSymbolicLink()) continue; // never follow links out of the recipe
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) copyRecipe(from, to);
    else if (entry.isFile()) { try { fs.copyFileSync(from, to); } catch { /* skip unreadable */ } }
  }
}

/**
 * R1 S2: a recipe source must be a REAL directory strictly inside homeDir.
 * Symlink/junction roots and non-directories are rejected; the resolved realpath
 * must still sit strictly inside the resolved home root (never the home root
 * itself). Returns null when the candidate is unsafe or absent.
 */
function safeRecipeSource(dir: string, homeRoot: string): string | null {
  let stat: fs.Stats;
  try { stat = fs.lstatSync(dir); } catch { return null; }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
  let real: string;
  let realHome: string;
  try { real = fs.realpathSync(dir); realHome = fs.realpathSync(homeRoot); } catch { return null; }
  return real.startsWith(realHome + path.sep) ? dir : null;
}

/** Create an isolated home with the issued credential; caller must cleanup() in finally. */
export function createIsolatedHome(
  paths: EvolverPaths,
  credential: ProviderCredential,
  base: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): IsolatedHome {
  const root = runnerWorkRoot(paths);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const home = fs.mkdtempSync(path.join(root, "home-"));
  // R1 S3: any failure after mkdtempSync removes the fresh temp home before
  // rethrowing, so a half-built isolated home (possibly with a token) never lingers.
  try {
    // Rework small fix 2: honor a SAFE ANTIGRAVITY_CONFIG_REL_DIR source (aligned
    // with agy-resolve.agyCliLogDir): a relative dir that stays inside paths.homeDir.
    // The destination is ALWAYS <home>/.gemini and the variable is removed from the
    // isolated env, so agy and parseIsolatedAccount read/write the same
    // <home>/.gemini/antigravity-cli/ directory during the isolated run.
    // R1 S2: the home root itself ("." / "sub/..") is REJECTED — only strict
    // subdirectories qualify; an unsafe custom source falls back to .gemini, and
    // a symlinked/non-directory .gemini skips the copy entirely (clean token-only home).
    const rel = base.ANTIGRAVITY_CONFIG_REL_DIR;
    const homeRoot = path.resolve(paths.homeDir);
    const candidate = typeof rel === "string" && rel.trim() && !path.isAbsolute(rel) ? path.resolve(homeRoot, rel) : null;
    const defaultSrc = path.join(paths.homeDir, ".gemini");
    const preferred = candidate && candidate.startsWith(homeRoot + path.sep) ? path.join(paths.homeDir, rel as string) : defaultSrc;
    const geminiSrc = safeRecipeSource(preferred, homeRoot) ??
      (preferred === defaultSrc ? null : safeRecipeSource(defaultSrc, homeRoot));
    const geminiDst = path.join(home, ".gemini");
    if (geminiSrc) copyRecipe(geminiSrc, geminiDst);
    const tokenDir = path.join(geminiDst, "antigravity-cli");
    fs.mkdirSync(tokenDir, { recursive: true });
    const tokenFile = path.join(tokenDir, "antigravity-oauth-token");
    fs.writeFileSync(tokenFile, JSON.stringify(credential.agyTokenFile), { mode: 0o600 });
    const env: NodeJS.ProcessEnv = { ...base, HOME: home, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" };
    delete env.ANTIGRAVITY_CONFIG_REL_DIR;
    if (platform === "win32") env.USERPROFILE = home;
    return { home, env, cleanup: () => { try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* swept later */ } } };
  } catch (error) {
    try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ }
    throw error;
  }
}

const AUTH_EMAIL_RE = /applyAuthResult:\s*email=([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

/** Parse the account actually used from the isolated home's cli.log (last applyAuthResult). */
export function parseIsolatedAccount(home: string): string | null {
  const logDir = path.join(home, ".gemini", "antigravity-cli", "log");
  let names: string[];
  try { names = fs.readdirSync(logDir).filter((n) => /^cli-.*\.log$/.test(n)); } catch { return null; }
  let last: string | null = null;
  for (const name of names.sort()) {
    let text: string;
    try { text = fs.readFileSync(path.join(logDir, name), "utf8"); } catch { continue; }
    const matches = [...text.matchAll(AUTH_EMAIL_RE)];
    if (matches.length) last = matches[matches.length - 1]![1]!;
  }
  return last;
}

export interface IsolationVerification { ok: boolean; actual: string | null; }

/** Hard check (master): the isolated run must have used exactly the selected account. */
export function verifyIsolation(home: string, expectedEmail: string): IsolationVerification {
  const actual = parseIsolatedAccount(home);
  const ok = actual !== null && actual.toLowerCase() === expectedEmail.toLowerCase();
  return { ok, actual };
}

/** Remove runner-work home-* / run-* dirs older than 24h (crash residue). */
export function cleanupStaleHomes(paths: EvolverPaths, now: number = Date.now()): string[] {
  const root = runnerWorkRoot(paths);
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^(home|run)-/.test(entry.name)) continue;
    const full = path.join(root, entry.name);
    try {
      const stat = fs.statSync(full);
      if (now - stat.mtimeMs > STALE_HOME_MS) { fs.rmSync(full, { recursive: true, force: true }); removed.push(full); }
    } catch { /* skip */ }
  }
  return removed;
}
