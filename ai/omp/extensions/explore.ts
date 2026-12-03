import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const MODE = "dotfiles.explore.mode";
const EXPERIMENT = "explore_experiment";
const DRAFT_TOOL = "explore_submit_draft";
const DRAFT = "dotfiles.explore.draft";
const REVIEW = "dotfiles.explore.review";
const DECISION = "dotfiles.explore.decision";
const DISCUSS = "Explore mode: discuss ideas and gather evidence. Do not implement without permission.";
const READ_TOOLS = ["read", "grep", "glob", "find", "ast_grep", "web_search"];
const DEFAULT_TIMEOUT_SECONDS = 15;
const MAX_TIMEOUT_SECONDS = 300;
const OUTPUT_LIMIT = 16_384;
const UNSAFE_DISPLAY = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu;

type Draft = { revision: number; markdown: string; path?: string };
type Review = { reviewId: string; sessionId: string; revision: number };
type Decision = { reviewId: string; approved: boolean; feedback?: string };
type DraftTurn = { prompt: string; focus: string; started: boolean; used: boolean };
type DiscussionWrites = { document?: string; approvalRequired?: boolean };

function branchState(ctx: ExtensionContext) {
	let draft: Draft | undefined;
	let currentReview: Review | undefined;
	const reviews = new Map<string, Review>();
	const decisions = new Map<string, Decision>();
	const sessionId = ctx.sessionManager.getSessionId();
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "custom") continue;
		if (entry.customType === MODE || entry.customType === DRAFT) currentReview = undefined;
		if (entry.customType === DRAFT) draft = entry.data as Draft;
		if (entry.customType === REVIEW) {
			const review = entry.data as Review;
			if (review.sessionId === sessionId) {
				reviews.set(review.reviewId, review);
				currentReview = review;
			}
		}
		if (entry.customType === DECISION) {
			const decision = entry.data as Decision;
			decisions.set(decision.reviewId, decision);
		}
	}
	return { draft, currentReview, reviews, decisions };
}

async function saveDraft(cwd: string, draft: Draft): Promise<Draft & { path: string }> {
	const path = join(".omp", "plans", `explore-${draft.revision}-${randomUUID()}_PLAN.md`);
	const absolutePath = join(cwd, path);
	await mkdir(dirname(absolutePath), { recursive: true });
	await writeFile(absolutePath, draft.markdown, { flag: "wx" });
	return { ...draft, path };
}

function escapeHtml(text: string): string {
	return text.replaceAll(UNSAFE_DISPLAY, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`)
		.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

async function regularWorkspacePath(cwd: string, path: string): Promise<string | undefined> {
	// Omp can reinterpret aliases, selectors, and Unicode whitespace before a write.
	if (path !== path.trim() || /^(?:@?~|@\/|\/\/|[\["'])|[:?\\]|[^\S ]/u.test(path)
		|| path.search(UNSAFE_DISPLAY) !== -1 || path.split("/").includes("..")) return;
	const target = resolve(cwd, path);
	const parts = relative(cwd, target).split(sep);
	if (parts[0] === ".." || !parts[0]) return;
	let current = cwd;
	for (const [index, part] of parts.entries()) {
		current = join(current, part);
		try {
			const entry = await lstat(current);
			if (index === parts.length - 1 ? !entry.isFile() : !entry.isDirectory()) return;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return target;
			throw err;
		}
	}
	return target;
}

function isDocumentation(cwd: string, path: string): boolean {
	const parts = relative(cwd, path).split(sep);
	const name = parts.at(-1)!;
	return !parts.some(part => part.startsWith("."))
		&& /\.(?:md|markdown|rst|adoc|asciidoc)$/i.test(name)
		&& !/^(?:agents|claude|gemini|skill)\.md$/i.test(name);
}

function editablePaths(input: Record<string, unknown>): string[] {
	// Omp supplies paths from hashline headers, not from move destinations.
	if (typeof input.input === "string" && Array.isArray(input.paths)
		&& input.paths.every(path => typeof path === "string")
		&& input.input.split("\n").every(line => /^(?:\[[^\r\n]+\]\r?$|\+|(?:PUT|CUT) |[ \t\r]*$)/.test(line))) {
		return input.paths;
	}
	if (typeof input.path === "string" && typeof input.old_string === "string" && typeof input.new_string === "string") {
		return [input.path];
	}
	return [];
}

function result(text: string, isError = false) {
	return { content: [{ type: "text" as const, text }], details: {}, isError };
}

async function runExperiment(script: string, repo: string, timeoutSeconds: number, signal?: AbortSignal) {
	const cwd = await mkdtemp(join(tmpdir(), "omp-explore-"));
	try {
		const path = join(cwd, "experiment.bash");
		await writeFile(path, script, { mode: 0o600 });
		signal?.throwIfAborted();
		const child = spawn("/bin/bash", ["--noprofile", "--norc", path], {
			cwd,
			detached: true,
			stdio: ["ignore", "pipe", "pipe"],
			env: { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd, EXPLORE_REPO: repo },
		});
		const done = Promise.withResolvers<{ code: number | null; childSignal: NodeJS.Signals | null }>();
		const chunks: Buffer[] = [];
		let size = 0;
		let truncated = false;
		let stopped: string | undefined;
		const collect = (chunk: Buffer) => {
			const kept = chunk.subarray(0, OUTPUT_LIMIT - size);
			if (kept.length) chunks.push(kept);
			size += kept.length;
			truncated ||= kept.length < chunk.length;
		};
		const killGroup = () => {
			if (!child.pid) return;
			try {
				process.kill(-child.pid, "SIGKILL");
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code !== "ESRCH") done.reject(err);
			}
		};
		const stop = (reason: string) => {
			stopped ??= reason;
			killGroup();
			child.stdout.destroy();
			child.stderr.destroy();
		};
		const abort = () => stop("Experiment cancelled.");
		child.stdout.on("data", collect);
		child.stderr.on("data", collect);
		// Stop background jobs before waiting for their output pipes to close.
		child.once("exit", killGroup);
		child.once("error", done.reject);
		child.once("close", (code, childSignal) => done.resolve({ code, childSignal }));
		const timer = setTimeout(() => stop("Experiment timed out."), timeoutSeconds * 1_000);
		signal?.addEventListener("abort", abort, { once: true });
		if (signal?.aborted) abort();
		try {
			const { code, childSignal } = await done.promise;
			const output = Buffer.concat(chunks, size).toString("utf8");
			const status = stopped ?? `Experiment exited: ${code ?? childSignal}.`;
			return result(`${status}\n${output}${truncated ? "\n[Output truncated]" : ""}`, stopped !== undefined || code !== 0);
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
		}
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
}

export default function explore(pi: ExtensionAPI) {
	let enabled = false;
	let session: ExtensionContext | undefined;
	let draftTurn: DraftTurn | undefined;
	let discussionWrites: DiscussionWrites = {};
	const approvedFiles = new Set<string>();
	let pendingApproval: Decision | undefined;
	let opening = false;

	async function request<T>(action: string, payload: object): Promise<T | undefined> {
		const reply = Promise.withResolvers<T | undefined>();
		const timer = setTimeout(() => reply.resolve(undefined), 5_000);
		try {
			pi.events.emit("plannotator:request", {
				requestId: randomUUID(),
				action,
				payload,
				respond: (response: { status: string; result?: T }) =>
					reply.resolve(response.status === "handled" ? response.result : undefined),
			});
			return await reply.promise;
		} finally {
			clearTimeout(timer);
		}
	}

	function recordDecision(input: Decision) {
		const ctx = session;
		if (!ctx || typeof input?.approved !== "boolean") return;
		const { draft, currentReview, reviews, decisions } = branchState(ctx);
		const review = reviews.get(input.reviewId);
		if (!review || decisions.has(input.reviewId) || pendingApproval?.reviewId === input.reviewId) return;
		const feedback = typeof input.feedback === "string" ? input.feedback : undefined;
		const decision = { reviewId: review.reviewId, approved: input.approved, feedback };
		if (decision.approved && enabled && ctx.hasUI && draft?.path && currentReview === review && draft.revision === review.revision) {
			// Moving the session tree back can hide a decision without undoing its implementation.
			if (ctx.sessionManager.getEntries().some(entry =>
				entry.type === "custom" && entry.customType === DECISION && (entry.data as Decision).reviewId === review.reviewId)) return;
			pendingApproval = decision;
			void startApprovedPlan(ctx, decision).catch(err => {
				if (session === ctx) ctx.ui.notify(`Could not start the approved Explore plan: ${err}. Run /draft-plan to retry.`, "error");
			});
			return;
		}
		pi.appendEntry(DECISION, decision);
		const status = decision.approved ? "approved; not started because this is not the current Explore review" : "reviewed";
		ctx.ui.notify(`Explore draft ${review.revision} ${status}.`, "info");
	}

	async function startApprovedPlan(ctx: ExtensionContext, decision: Decision) {
		try {
			while (session === ctx && enabled && pendingApproval === decision) {
				// Keep Explore's tool restrictions in place until the current turn and queued turns finish.
				if (draftTurn || opening || !ctx.isIdle() || ctx.hasPendingMessages()) {
					await delay(100);
					continue;
				}
				const { draft, currentReview } = branchState(ctx);
				if (!draft?.path || currentReview?.reviewId !== decision.reviewId) return;
				const fence = "`".repeat(Math.max(2, ...[...draft.markdown.matchAll(/`+/g)].map(match => match[0].length)) + 1);
				const notes = decision.feedback ? `\n\nReviewer notes (apply only within the approved scope):\n${decision.feedback}` : "";
				// The follow-up can start as soon as it enters Omp's queue. Lift the
				// tool gate now, but record the transition only after queue admission.
				enabled = false;
				try {
					await syncTools();
					if (session !== ctx || pendingApproval !== decision) return;
					await pi.sendUserMessage(
						`I approved Explore draft ${draft.revision}. Explore mode is off. Implement the approved snapshot below in this workspace, not any later edits to ${draft.path}.\n\n${fence}markdown\n${draft.markdown}\n${fence}${notes}`,
						{ deliverAs: "followUp" },
					);
				} catch (err) {
					if (session === ctx && pendingApproval === decision) {
						enabled = true;
						await syncTools();
					}
					throw err;
				}
				if (session !== ctx || pendingApproval !== decision) return;
				pi.appendEntry(DECISION, decision);
				await setExplore(ctx, false);
				ctx.ui.notify(`Explore draft ${draft.revision} approved. Starting implementation.`, "info");
				return;
			}
		} finally {
			if (pendingApproval === decision) pendingApproval = undefined;
		}
	}

	async function recoverDecisions(ctx: ExtensionContext) {
		const owner = session;
		const { reviews, decisions } = branchState(ctx);
		await Promise.all([...reviews.keys()].filter(id => !decisions.has(id)).map(async reviewId => {
			const reply = await request<Decision & { status: string }>("review-status", { reviewId });
			if (owner === session && reply?.status === "completed") recordDecision(reply);
		}));
	}

	async function openReview(ctx: ExtensionContext, draft: Draft) {
		const owner = session;
		opening = true;
		try {
			if (!draft.path) {
				draft = await saveDraft(ctx.cwd, draft);
				if (owner !== session) return false;
				pi.appendEntry(DRAFT, draft);
			}
			const reply = await request<{ reviewId: string }>("plan-review", { planContent: draft.markdown, planFilePath: draft.path });
			if (owner !== session) return false;
			if (!reply?.reviewId) {
				ctx.ui.notify("Draft saved. Plannotator did not open. Use /draft-plan reopen to retry.", "warning");
				return false;
			}
			pi.appendEntry(REVIEW, {
				reviewId: reply.reviewId,
				sessionId: ctx.sessionManager.getSessionId(),
				revision: draft.revision,
			} satisfies Review);
			return true;
		} finally {
			opening = false;
		}
	}

	async function syncTools() {
		const active = pi.getActiveTools();
		const next = active.filter(name => name !== EXPERIMENT && name !== DRAFT_TOOL);
		if (enabled) next.push(draftTurn ? DRAFT_TOOL : EXPERIMENT);
		if (next.length !== active.length || next.some(name => !active.includes(name))) await pi.setActiveTools(next);
	}

	async function setExplore(ctx: ExtensionContext, next: boolean) {
		pi.appendEntry(MODE, next);
		enabled = next;
		pendingApproval = undefined;
		discussionWrites = {};
		approvedFiles.clear();
		ctx.ui.setStatus(MODE, enabled ? "Explore" : undefined);
		await syncTools();
	}

	async function restore(_event: unknown, ctx: ExtensionContext) {
		if (ctx.agent.kind !== "main") return;
		session = ctx;
		draftTurn = undefined;
		pendingApproval = undefined;
		discussionWrites = {};
		approvedFiles.clear();
		const entry = ctx.sessionManager.getBranch().findLast(entry => entry.type === "custom" && entry.customType === MODE);
		enabled = entry?.type === "custom" && entry.data === true;
		ctx.ui.setStatus(MODE, enabled ? "Explore" : undefined);
		await syncTools();
		if (enabled && ctx.hasUI) void recoverDecisions(ctx).catch(err => {
			if (session === ctx) ctx.ui.notify(`Could not recover Explore review notes: ${err}`, "warning");
		});
	}

	pi.on("session_start", restore);
	pi.on("session_switch", restore);
	pi.on("session_branch", restore);
	pi.on("session_tree", restore);
	pi.on("session_shutdown", () => {
		session = undefined;
		draftTurn = undefined;
	});
	pi.on("agent_end", async () => {
		if (!draftTurn) return;
		draftTurn = undefined;
		await syncTools();
	});
	pi.events.on("plannotator:review-result", data => recordDecision(data as Decision));
	pi.on("before_agent_start", async (event, ctx) => {
		if (!enabled || ctx.agent.kind !== "main") return;
		discussionWrites = {};
		const turn = draftTurn;
		if (turn && !turn.started && event.prompt === turn.prompt) {
			turn.started = true;
			return { systemPrompt: [
				...event.systemPrompt,
				DISCUSS,
				"This turn only: draft a concrete Markdown implementation plan based on the session. Submit it once with explore_submit_draft. Do not write files, execute the plan, or run experiments.",
			] };
		}
		if (turn && !turn.used) {
			draftTurn = undefined;
			await syncTools();
		}
		return { systemPrompt: [
			...event.systemPrompt,
			DISCUSS,
			"Create or update one documentation file without asking, then report what changed. If you expect to change multiple files, ask before starting. Other file changes require approval unless already granted for those files. Never work around a denial.",
			"Do not create, revise, or submit a plan in ordinary chat. Use the dedicated experiment tool to request permission for scripts, including temporary scripts and longer runs. Experiments are read-only probes with disposable scratch output.",
		] };
	});
	pi.on("context", (event, ctx) => {
		if (!enabled || ctx.agent.kind !== "main") return;
		const { draft, reviews, decisions } = branchState(ctx);
		const notes = [...decisions.values()].flatMap(decision => {
			const review = reviews.get(decision.reviewId);
			return review && decision.feedback ? [`Review notes for revision ${review.revision}:\n${decision.feedback}`] : [];
		});
		if (draftTurn?.started && !draftTurn.used) {
			if (draftTurn.focus) notes.unshift(`Requested focus: ${draftTurn.focus}`);
			if (draft) notes.push(`Previous draft (revision ${draft.revision}):\n${draft.markdown}`);
		}
		if (!notes.length) return;
		return { messages: [{
			role: "custom",
			customType: REVIEW,
			content: `Explore session reference material. Review notes alone do not authorize revision or execution.\n\n${notes.join("\n\n")}`,
			display: false,
			timestamp: 0,
		}, ...event.messages] };
	});
	pi.on("before_subagent_spawn", () => enabled ? { block: true, reason: "Explore does not delegate." } : undefined);
	pi.on("tool_call", async ({ toolName, input }, ctx) => {
		if (!enabled) return;
		if (toolName === EXPERIMENT && !draftTurn) return;
		if (toolName === DRAFT_TOOL && draftTurn?.started && !draftTurn.used) return;
		if (pi.getAllTools().some(tool => tool.name === toolName && tool.sourceInfo.source === "builtin")) {
			if (READ_TOOLS.includes(toolName)) return;
			if ((toolName === "write" || toolName === "edit") && !draftTurn && ctx.hasUI && ctx.agent.kind === "main") {
				const path = typeof input.path === "string" ? pi.pi.unwrapHashlineHeaderPath(input.path) : undefined;
				const paths: unknown[] = toolName === "edit" && Array.isArray(input.paths) ? input.paths : [path];
				if (paths.some(path => typeof path === "string" && path.includes(":"))) {
					return { block: true, reason: "Explore does not allow writes to URL targets." };
				}
				const turn = discussionWrites;
				const owner = session;
				const candidates = toolName === "write" ? (path ? [path] : []) : editablePaths(input);
				const files = await Promise.all(candidates.map(file => regularWorkspacePath(ctx.cwd, file)));
				if (!enabled || draftTurn || owner !== session || turn !== discussionWrites) {
					return { block: true, reason: "Explore discussion ended." };
				}
				const [file] = files;
				if (file && files.every(file => file !== undefined && approvedFiles.has(file))) {
					turn.approvalRequired = true;
					return;
				}
				if (files.length === 1 && file && isDocumentation(ctx.cwd, file) && !turn.approvalRequired
					&& (turn.document === undefined || turn.document === file)) {
					turn.document = file;
					return;
				}
				const preview = toolName === "write"
					? `${input.path}\n\n${input.content}`
					: typeof input.input === "string" ? input.input : JSON.stringify(input, null, 2);
				const remembered = files.filter((file): file is string => file !== undefined);
				const scope = remembered.length
					? `Further writes and in-place edits to these files will not ask again in this Explore session:\n${remembered.join("\n")}`
					: "This approval applies to this change only.";
				const full = `Allow ${toolName} in Explore mode?\nWorking directory: ${ctx.cwd}\n\n${preview}\n\n${scope}`
					.replaceAll(UNSAFE_DISPLAY, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
				const approved = ctx.ui.approve
					? await ctx.ui.approve({ full, compact: full }) === "once"
					: await ctx.ui.select(full, ["Deny", "Approve"]) === "Approve";
				if (approved && enabled && !draftTurn && owner === session && turn === discussionWrites) {
					for (const file of remembered) approvedFiles.add(file);
					turn.approvalRequired = true;
					return;
				}
				return { block: true, reason: "Explore file change not approved." };
			}
		}
		return { block: true, reason: `Explore does not allow ${toolName}.` };
	});

	pi.registerCommand("explore", {
		description: "Enter Explore mode or show status; use /explore off to leave",
		async handler(args, ctx) {
			const action = args.trim();
			if (action && action !== "off" && action !== "status") {
				ctx.ui.notify("Usage: /explore [status|off]", "warning");
				return;
			}
			const next = action === "status" ? enabled : action !== "off";
			if (next !== enabled) {
				if (ctx.agent.kind !== "main" || !ctx.hasUI || !ctx.isIdle() || ctx.hasPendingMessages() || draftTurn || opening || pendingApproval) {
					ctx.ui.notify("Change Explore mode from an idle main session.", "warning");
					return;
				}
				if (next) {
					if (!ctx.sessionManager.getSessionFile() || !ctx.sessionModes) {
						ctx.ui.notify("Explore requires a saved interactive session.", "warning");
						return;
					}
					if (Object.values(ctx.sessionModes.getState()).some(mode => mode.status !== "inactive") || ctx.getAsyncJobSnapshot()?.running.length) {
						ctx.ui.notify("Exit other modes and stop active jobs before entering Explore.", "warning");
						return;
					}
					if (pi.getCommands().some(command => command.name === "plannotator-plan-mode")) {
						const owner = session;
						const status = await request<{ phase: string }>("plan-mode", { mode: "status" });
						if (owner !== session) return;
						if (status?.phase !== "idle") {
							ctx.ui.notify("Exit Plannotator plan mode before entering Explore.", "warning");
							return;
						}
					}
				}
				await setExplore(ctx, next);
			}
			ctx.ui.notify(`Explore ${enabled ? "on" : "off"}.`, "info");
		},
	});

	pi.registerCommand("draft-plan", {
		description: "Draft one Explore plan revision, or reopen the latest review",
		async handler(args, ctx) {
			if (!enabled || !ctx.hasUI || !ctx.isIdle() || ctx.hasPendingMessages() || draftTurn || opening || pendingApproval) {
				ctx.ui.notify("Use /draft-plan from an idle Explore session.", "warning");
				return;
			}
			const focus = args.trim();
			if (focus === "reopen") {
				const { draft } = branchState(ctx);
				if (draft) await openReview(ctx, draft);
				else ctx.ui.notify("No Explore draft to reopen.", "warning");
				return;
			}
			const turn: DraftTurn = {
				prompt: `Draft the next Explore plan revision. Request ID: ${randomUUID()}`,
				focus,
				started: false,
				used: false,
			};
			draftTurn = turn;
			try {
				await recoverDecisions(ctx);
				if (draftTurn !== turn) return;
				if (pendingApproval) {
					draftTurn = undefined;
					return;
				}
				await syncTools();
				// Do not hold the command handler while the model turn runs.
				void pi.sendUserMessage(turn.prompt).catch(async err => {
					if (draftTurn !== turn) return;
					draftTurn = undefined;
					await syncTools();
					ctx.ui.notify(`Could not start drafting: ${err}`, "error");
				});
			} catch (err) {
				if (draftTurn === turn) {
					draftTurn = undefined;
					await syncTools();
				}
				throw err;
			}
		},
	});

	pi.registerTool({
		name: DRAFT_TOOL,
		label: "Submit Explore draft",
		description: "Save one Markdown plan under .omp/plans/ and open it for Plannotator review. Only available during a user-requested draft turn.",
		parameters: pi.zod.object({ markdown: pi.zod.string().trim().min(1).max(40_000) }),
		defaultInactive: true,
		loadMode: "essential",
		approval: "write",
		async execute(_id, { markdown }, signal, _onUpdate, ctx) {
			const turn = draftTurn;
			if (!enabled || !turn?.started || turn.used || signal?.aborted) {
				return result("Use /draft-plan to authorize a new draft.", true);
			}
			turn.used = true;
			const { draft: previous } = branchState(ctx);
			const draft = await saveDraft(ctx.cwd, { revision: (previous?.revision ?? 0) + 1, markdown });
			if (draftTurn !== turn || signal?.aborted) return result(`Draft saved to ${draft.path}; review cancelled.`, true);
			pi.appendEntry(DRAFT, draft);
			const opened = await openReview(ctx, draft);
			return result(`Explore draft ${draft.revision} saved to ${draft.path}. ${opened ? "Plannotator review opened." : "Use /draft-plan reopen to retry review."}`);
		},
	});

	pi.registerTool({
		name: EXPERIMENT,
		label: "Explore experiment",
		description: "Run a Bash probe after explicit user approval. Use $EXPLORE_REPO for read-only inputs. Write disposable output only to the scratch directory. No implementation, installs, or remote mutations.",
		parameters: pi.zod.object({
			script: pi.zod.string().min(1).max(4_000),
			timeout_seconds: pi.zod.number().int().min(1).max(MAX_TIMEOUT_SECONDS).optional()
				.describe(`Run limit in seconds. Default: ${DEFAULT_TIMEOUT_SECONDS}. The user approves the limit with the script.`),
		}),
		defaultInactive: true,
		approval: "exec",
		async execute(_id, { script, timeout_seconds = DEFAULT_TIMEOUT_SECONDS }, signal, _onUpdate, ctx) {
			if (!enabled || draftTurn || !ctx.hasUI || !ctx.ui.formDialog) return result("Experiments require interactive discussion mode.", true);
			if (script.search(UNSAFE_DISPLAY) !== -1) {
				return result("Remove control characters from the script before requesting approval.", true);
			}
			const decision = await ctx.ui.formDialog(`<form>
<p>Run this Bash script once in a fresh scratch directory? It runs with your local permissions, not in a sandbox. Limit: ${timeout_seconds} seconds.</p>
<p>EXPLORE_REPO: ${escapeHtml(ctx.cwd)}</p>
<pre>${escapeHtml(script)}</pre>
<label><input type="checkbox" name="run" value="approve"> Approve this run</label>
</form>`, { signal });
			if (decision?.data.run !== "approve" || decision.timedOut || signal?.aborted) return result("Experiment not approved.", true);
			return runExperiment(script, ctx.cwd, timeout_seconds, signal);
		},
	});
}
