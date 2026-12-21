import fs from "node:fs";
import path from "node:path";

/**
 * Single authoritative pack path safety validator (fix-r6-20261211 EV-L5).
 * Shared by the v2 Git reconcile (src/sync/reconcile.ts, over Git tree entries)
 * and the v1 staging activation (src/sync/syncer.ts, over an lstat walk of the
 * staging directory). Both inputs describe the exact content that would become
 * the live pack, so the same rules apply: unsafe components, case/file-dir
 * collisions, and symbolic links at CORE.md / manifest.json / CHANGELOG* /
 * skills are refused before any content is read or activated.
 */
export interface PackPathEntry {
  mode: string;
}

export function validatePackPaths(files: ReadonlyMap<string, PackPathEntry>): void {
  const paths = new Map<string, string>();
  for (const [name, entry] of files) {
    const parts = name.split("/");
    let prefix = "";
    for (const part of parts) {
      if (!part || /^\.{1,2}$/.test(part) || /^\.git$/i.test(part) ||
          (process.platform === "win32" && (/[\\:<>|?*"\x00-\x1f]/.test(part) ||
            /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)))) {
        throw new Error("Unsafe Git pack path: " + name);
      }
      prefix += (prefix ? "/" : "") + part;
      const key = process.platform === "win32" || process.platform === "darwin" ? prefix.toLowerCase() : prefix;
      const previous = paths.get(key);
      if ((previous && previous !== prefix) || (prefix !== name && files.has(prefix))) {
        throw new Error("Colliding Git pack paths at " + name);
      }
      paths.set(key, prefix);
    }
    if (entry.mode === "120000" && /^(?:CORE\.md|manifest\.json|CHANGELOG[^/]*|skills|tool-library)(?:\/|$)/i.test(name)) {
      throw new Error("Refusing to reconcile a symbolic link at " + name);
    }
  }
}

/**
 * Describe a staging directory as pack tree entries using lstat, so symbolic
 * links are seen as links (120000) and never followed. The top-level .git
 * metadata is excluded exactly like Git excludes it from a tracked tree;
 * every other entry that copyDirAtomic would activate is validated.
 */
export function collectStagingPackPaths(root: string): Map<string, PackPathEntry> {
  const files = new Map<string, PackPathEntry>();
  const walk = (dir: string, prefix: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!prefix && entry.name === ".git") continue;
      const name = prefix ? prefix + "/" + entry.name : entry.name;
      const full = path.join(dir, entry.name);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) {
        files.set(name, { mode: "120000" });
      } else if (stat.isDirectory()) {
        walk(full, name);
      } else if (stat.isFile()) {
        files.set(name, { mode: (stat.mode & 0o111) !== 0 ? "100755" : "100644" });
      } else {
        throw new Error("Unsupported pack entry: " + name);
      }
    }
  };
  walk(root, "");
  return files;
}
