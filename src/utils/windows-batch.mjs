/**
 * Single authoritative Windows batch transport escaping, shared by the core
 * command planner (src/utils/proc.ts) and the installer (scripts/lib/installer.mjs).
 *
 * Algorithm locked by fix-r6-20261211 COMMON-R6 / deep-audit EV-D1: identical
 * to the verified plugin transport in paseo-plugin/server/cli-process.ts
 * (batchLine). The plugin copy stays standalone because the Paseo host builds
 * it without the core source tree; keep the two in sync.
 *
 * A non-standard .cmd wrapper is launched as `cmd /d /s /c "<line>"` with
 * windowsVerbatimArguments. The line is parsed twice: once by cmd.exe /c and
 * once when the batch wrapper re-expands %*. Each argument is therefore
 * quoted for the native executable parser and caret-escaped twice, so both
 * layers keep quotes and & | ; , etc. literal.
 */

export const CMD_META = /[()[\]%!^"\x60<>&|;, *?\t]/g;

/** Quote for the Windows executable (MSVCRT-style) argument parser.
 * @param {string} arg
 * @returns {string}
 */
export function quoteWindowsNativeArg(arg) {
  return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1") + '"';
}

/** Caret-escape every cmd.exe metacharacter once.
 * @param {string} value
 * @returns {string}
 */
export function escapeWindowsBatch(value) {
  return value.replace(CMD_META, "^$&");
}

/** Quote for the native parser, then escape both cmd.exe parse layers.
 * @param {string} arg
 * @returns {string}
 */
export function quoteWindowsCmdArg(arg) {
  if (/[\0\r\n]/.test(arg)) throw new Error("A Windows batch argument cannot contain NUL or line breaks");
  return escapeWindowsBatch(escapeWindowsBatch(quoteWindowsNativeArg(arg)));
}

/** Build the quoted `cmd /c` payload for a batch script and its arguments.
 * Rejects `!`: delayed expansion (registry DelayedExpansion or a wrapper's
 * `setlocal EnableDelayedExpansion`) rewrites/splits `!` after the %* re-parse,
 * and caret escaping cannot prevent it. Such text must use stdin or a direct
 * .exe/.js entry instead of a batch wrapper.
 * @param {string} script
 * @param {string[]} args
 * @returns {string}
 */
export function windowsBatchLine(script, args) {
  if (/[\0\r\n]/.test(script)) throw new Error("Invalid Windows batch path");
  if ([script, ...args].some((arg) => arg.includes("!"))) {
    throw new Error("A Windows batch argument cannot contain '!' (delayed expansion rewrites it through a batch wrapper); pass the text on stdin or point directly at the .exe/.js entry");
  }
  const line = [escapeWindowsBatch(script), ...args.map(quoteWindowsCmdArg)].join(" ");
  // cmd.exe has a smaller limit than CreateProcess. Fail before any truncation.
  if (line.length > 8000) throw new Error("Arguments exceed the Windows batch command-line limit");
  return '"' + line + '"';
}

/** The single cmd.exe switch set: /d disables AutoRun, /s preserves the quoted
 * line, /v:off disables delayed expansion for the first parse layer.
 */
export const CMD_SWITCHES = ["/d", "/s", "/v:off", "/c"];

/** Complete cmd.exe argv for a batch script + arguments (flags + escaped line).
 * @param {string} script
 * @param {string[]} args
 * @returns {string[]}
 */
export function windowsCmdInvocation(script, args) {
  return [...CMD_SWITCHES, windowsBatchLine(script, args)];
}

/**
 * UTF-8 code page fallback for the cmd.exe batch transport (deep-audit EN-E2).
 * `chcp 65001` makes cmd.exe's own diagnostics (e.g. "'x' is not recognized as
 * an internal or external command" / its zh-CN GBK equivalent) emit UTF-8
 * instead of the system ANSI code page, so runner classification patterns keep
 * matching on Chinese Windows. `>nul` keeps the "Active code page: 65001"
 * banner out of stdout (the JSON contract must never be polluted).
 *
 * Deliberately kept OUTSIDE windowsBatchLine: the byte-identical plugin twin
 * (paseo-plugin/server/cli-process.ts batchLine, guarded by
 * test/r6-f1-escape-consistency.test.ts) must not change. The prefix is consumed
 * by the FIRST cmd.exe parse layer (before the wrapper re-expands %*), so it
 * needs no caret escaping and cannot interact with the double-escaped argv.
 * The 8000-char batch limit already leaves headroom below cmd's 8191 ceiling
 * for this 19-char prefix plus the /d /s /v:off /c switches.
 */
export const UTF8_CODEPAGE_PREFIX = "chcp 65001 >nul & ";

/** Wrap an already-quoted windowsBatchLine payload with the UTF-8 code page
 * fallback. Execution-time only; the planned argv stays twin-identical.
 * @param {string} quotedLine
 * @returns {string}
 */
export function withUtf8CodePageLine(quotedLine) {
  return '"' + UTF8_CODEPAGE_PREFIX + quotedLine.slice(1, -1) + '"';
}
