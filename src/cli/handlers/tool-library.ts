/**
 * R33 (dispatch 107-B): `tool-library` CLI subcommand.
 *
 * list/lookup are pure pack reads; record/toggle/delete run under the pack
 * write lock inside the store (staging -> full lint -> atomic apply -> Git
 * commit). Every command emits structured JSON; validation, sanitization and
 * missing-target failures exit non-zero with a plain-Chinese `error` field.
 */
import fs from "node:fs";
import { expandTilde } from "../../paths.js";
import {
  deleteToolLibrary,
  listToolLibrary,
  lookupToolLibrary,
  recordToolLibrary,
  toggleToolLibrary,
} from "../../tool-library/store.js";
import type { ToolRecordPayload } from "../../tool-library/types.js";
import { oneOfFlag, textFlag } from "../args.js";
import type { CliContext } from "../context.js";

function emit(result: { ok: boolean; error?: string | null }): void {
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (!result.ok) process.exitCode = 1;
}

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error", reject);
  });
}

export async function toolLibrary(context: CliContext): Promise<void> {
  const { positional, flags, config, paths } = context;
  const sub = positional[1];
  const packDir = expandTilde(config.pack.localRepo, paths.homeDir);
  try {
    switch (sub) {
      case "list": {
        emit(listToolLibrary(packDir, {
          host: textFlag(flags, "host"),
          query: textFlag(flags, "query"),
          includeDisabled: flags["include-disabled"] === true,
        }));
        return;
      }
      case "lookup": {
        emit(lookupToolLibrary(packDir, {
          id: textFlag(flags, "id"),
          query: textFlag(flags, "query"),
          fingerprint: textFlag(flags, "fingerprint"),
          host: textFlag(flags, "host"),
          platform: oneOfFlag(flags, "platform", ["windows", "linux", "macos"]),
          includeDisabled: flags["include-disabled"] === true,
        }));
        return;
      }
      case "record": {
        const file = textFlag(flags, "file");
        const raw = file ? fs.readFileSync(file, "utf8") : await readStdin();
        let payload: ToolRecordPayload;
        try {
          payload = JSON.parse(raw) as ToolRecordPayload;
        } catch {
          throw new Error("登记内容不是合法 JSON，请检查 tool/host 载荷");
        }
        emit(recordToolLibrary(config, paths, payload));
        return;
      }
      case "toggle": {
        const tool = textFlag(flags, "tool");
        if (!tool) throw new Error("toggle 需要 --tool <toolId>");
        const status = oneOfFlag(flags, "status", ["active", "disabled"]);
        if (!status) throw new Error("toggle 需要 --status <active|disabled>");
        emit(toggleToolLibrary(config, paths, { tool, script: textFlag(flags, "script"), status }));
        return;
      }
      case "delete": {
        emit(deleteToolLibrary(config, paths, {
          tool: textFlag(flags, "tool"),
          script: textFlag(flags, "script"),
          host: textFlag(flags, "host"),
        }));
        return;
      }
      default:
        throw new Error("Usage: agent-evolver tool-library <list|lookup|record|toggle|delete> [options]");
    }
  } catch (error) {
    emit({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}
