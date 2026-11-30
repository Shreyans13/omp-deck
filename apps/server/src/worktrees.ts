/**
 * Git worktree discovery for the deck's worktree-first session flow.
 *
 * Every dev session should run in a `.wt/<worktree>` worktree — the primary
 * checkout stays pristine (fetch/pull only). The deck surfaces the worktree
 * list in the session picker and warns when a session would start in the
 * primary checkout. This module is the server half of that mechanism: it runs
 * `git worktree list --porcelain` from the selected workspace and parses it
 * into protocol-shaped entries.
 */

import type { ListWorktreesResponse, WorktreeEntry } from "@omp-deck/protocol";
import * as path from "node:path";
import * as fs from "node:fs";

function shortLabel(entry: { path: string; branch: string | null; isPrimary: boolean }): string {
	if (entry.isPrimary) return "main";
	if (entry.branch) return entry.branch.split("/").pop() ?? entry.branch;
	const tail = path.basename(entry.path);
	return tail.length > 0 ? tail : entry.path;
}

/**
 * List the worktrees of the git repo containing `cwd`. Returns
 * `{ root: null, worktrees: [] }` when `cwd` is not inside a git repo — the
 * caller treats that as "no worktree support for this workspace" and hides
 * the picker/guard rather than erroring. The primary checkout is the first
 * entry git reports; `root` is its absolute path.
 */
export function listWorktrees(cwd: string): ListWorktreesResponse {
	if (!fs.existsSync(cwd)) return { root: null, worktrees: [] };

	let proc;
	try {
		proc = Bun.spawnSync({
			cmd: ["git", "worktree", "list", "--porcelain"],
			cwd,
			stdout: "pipe",
			stderr: "pipe",
		});
	} catch {
		// git unavailable or cwd unusable — treat as "no worktree support".
		return { root: null, worktrees: [] };
	}
	if (proc.exitCode !== 0) return { root: null, worktrees: [] };

	const out = new TextDecoder().decode(proc.stdout);
	const entries = parsePorcelain(out);
	if (entries.length === 0) return { root: null, worktrees: [] };

	// Primary = first entry git reports (the main checkout).
	const primary = entries[0]!;
	const root = path.resolve(primary.path);

	const worktrees: WorktreeEntry[] = entries.map((w, i) => {
		const isPrimary = i === 0;
		const label = shortLabel({ path: w.path, branch: w.branch, isPrimary });
		return {
			path: path.resolve(w.path),
			branch: w.branch,
			head: w.head,
			isPrimary,
			label,
		};
	});

	return { root, worktrees };
}

/** Error/guidance message used by the POST /sessions guard and surfaced to clients. */
export function primaryCheckoutWarning(root: string): string {
	return (
		`Session starts in the primary checkout (${path.basename(root)}) — ` +
		"dev work belongs in a git worktree. Pick one in the picker or run `git worktree add .wt/<name> -b <branch>`. " +
		"See CONTRIBUTING.md → Worktree-first development."
	);
}

/** True when `cwd` resolves to the primary checkout of its repo. */
export function isPrimaryCheckout(cwd: string, root: string | null): boolean {
	if (!root) return false;
	return path.resolve(cwd) === path.resolve(root);
}

interface ParsedWorktree {
	path: string;
	head: string | null;
	branch: string | null;
}

/**
 * Parse `git worktree list --porcelain`. Each worktree is one blank-line-
 * separated block of `key value` lines:
 *
 *   worktree <abs path>
 *   HEAD <sha>
 *   branch refs/heads/<name>   (or `detached`, or `bare`)
 *
 * Bare entries are skipped; `HEAD`/`branch` are optional.
 */
function parsePorcelain(out: string): ParsedWorktree[] {
	const blocks = out
		.split(/\n\s*\n/)
		.map((b) => b.split("\n").map((l) => l.trim()).filter((l) => l.length > 0))
		.filter((lines) => lines.length > 0);

	const entries: ParsedWorktree[] = [];
	for (const lines of blocks) {
		let pathLine: string | null = null;
		let head: string | null = null;
		let branch: string | null = null;
		let bare = false;
		for (const line of lines) {
			if (line.startsWith("worktree ")) pathLine = line.slice("worktree ".length).trim();
			else if (line.startsWith("HEAD ")) head = line.slice("HEAD ".length).trim();
			else if (line.startsWith("branch ")) branch = line.slice("branch ".length).trim();
			else if (line === "detached") branch = null;
			else if (line === "bare") bare = true;
		}
		if (bare || !pathLine) continue;
		entries.push({
			path: pathLine,
			head,
			branch: branch?.startsWith("refs/heads/") ? branch.slice("refs/heads/".length) : branch,
		});
	}
	return entries;
}
