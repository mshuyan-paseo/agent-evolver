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
import { isValidToolLibraryId, type ToolRecordPayload } from "../../tool-library/types.js";
import { redactCliErrorText } from "../../utils/safe-error-text.js";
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

/** R118 M1: CLI-boundary identifier check using the store's single regex contract. */
function toolLibraryId(value: string | undefined, label: string): string | undefined {
  if (value !== undefined && !isValidToolLibraryId(value)) {
    throw new Error(`${label}必须为小写 kebab-case（如 headless-browser）`);
  }
  return value;
}

export async function toolLibrary(context: CliContext): Promise<void> {
  const { positional, flags, config, paths } = context;
  const sub = positional[1];
  const packDir = expandTilde(config.pack.localRepo, paths.homeDir);
  try {
    switch (sub) {
      case "list": {
        emit(listToolLibrary(packDir, {
          host: toolLibraryId(textFlag(flags, "host"), "主机 id "),
          query: textFlag(flags, "query"),
          includeDisabled: flags["include-disabled"] === true,
        }));
        return;
      }
      case "lookup": {
        emit(lookupToolLibrary(packDir, {
          id: toolLibraryId(textFlag(flags, "id"), "工具 id "),
          query: textFlag(flags, "query"),
          fingerprint: textFlag(flags, "fingerprint"),
          host: toolLibraryId(textFlag(flags, "host"), "主机 id "),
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
        toolLibraryId(payload?.tool?.id, "工具 id ");
        toolLibraryId(payload?.host?.hostId, "主机 id ");
        emit(recordToolLibrary(config, paths, payload));
        return;
      }
      case "toggle": {
        const tool = textFlag(flags, "tool");
        if (!tool) throw new Error("toggle 需要 --tool <toolId>");
        toolLibraryId(tool, "工具 id ");
        toolLibraryId(textFlag(flags, "script"), "脚本 id ");
        const status = oneOfFlag(flags, "status", ["active", "disabled"]);
        if (!status) throw new Error("toggle 需要 --status <active|disabled>");
        emit(toggleToolLibrary(config, paths, { tool, script: textFlag(flags, "script"), status }));
        return;
      }
      case "delete": {
        emit(deleteToolLibrary(config, paths, {
          tool: toolLibraryId(textFlag(flags, "tool"), "工具 id "),
          script: toolLibraryId(textFlag(flags, "script"), "脚本 id "),
          host: toolLibraryId(textFlag(flags, "host"), "主机 id "),
        }));
        return;
      }
      default:
        throw new Error("Usage: agent-evolver tool-library <list|lookup|record|toggle|delete> [options]");
    }
  } catch (error) {
    emit({ ok: false, error: redactCliErrorText(error instanceof Error ? error.message : String(error), {
      homeDirs: [paths.homeDir, paths.evolverHome],
    }) });
  }
}
