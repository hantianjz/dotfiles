import { expect, onTestFinished, test } from "bun:test";
import { existsSync, linkSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import explore from "../ai/omp/extensions/explore";

function session(cwd = process.cwd()) {
	const hooks = new Map<string, Function>();
	const commands = new Map<string, Function>();
	const tools = new Map<string, Function>();
	const listeners = new Map<string, Function>();
	const entries: { type: string; customType: string; data: boolean | { markdown?: string } }[] = [];
	const opened: string[] = [];
	const statuses = new Map<string, object>();
	const notifications: string[] = [];
	let active = ["read", "bash", "write"];
	let prompt = "";
	const prompts: string[] = [];
	let idle = true;
	let branchEnd: number | undefined;
	let rejectSend = false;
	const approvals: string[] = [];
	let approved: Record<string, string> | undefined;
	let timedOut = false;
	let available = true;
	let jobs = 0;
	let sessionId = "session-a";
	let model = "manual";
	let promptModel = model;
	let unavailableModel: string | undefined;
	const schema = {
		min: () => schema, max: () => schema, trim: () => schema,
		int: () => schema, optional: () => schema, describe: () => schema,
	};
	const ctx = {
		agent: { kind: "main" }, hasUI: true, cwd,
		isIdle: () => idle,
		hasPendingMessages: () => false,
		getAsyncJobSnapshot: () => ({ running: Array(jobs).fill({}) }),
		models: {
			current: () => model,
			resolve: (role: string) => ({ "@plan": "plan-fixture", "@default": "default-fixture" })[role],
		},
		sessionModes: { getState: () => ({ plan: { status: "inactive" } }) },
		sessionManager: {
			getBranch: () => entries.slice(0, branchEnd),
			getEntries: () => entries,
			getSessionId: () => sessionId,
			getSessionFile: () => "saved.jsonl",
		},
		ui: {
			setStatus: () => {},
			notify: (message: string) => notifications.push(message),
			formDialog: async (html: string) => {
				approvals.push(html);
				const data = approved;
				approved = undefined;
				return data === undefined ? undefined : { data, timedOut };
			},
		},
	};
	explore({
		pi: { unwrapHashlineHeaderPath: (path: string) => path },
		on: (name: string, handler: Function) => hooks.set(name, handler),
		getCommands: () => [],
		getAllTools: () => [
			{ name: "read", sourceInfo: { source: "builtin" } },
			{ name: "todo", sourceInfo: { source: "builtin" } },
			{ name: "bash", sourceInfo: { source: "builtin" } },
			{ name: "write", sourceInfo: { source: "builtin" } },
			{ name: "edit", sourceInfo: { source: "builtin" } },
			{ name: "grep", sourceInfo: { source: "extension" } },
		],
		getActiveTools: () => active,
		setActiveTools: async (next: string[]) => { active = next; },
		setModel: async (next: string) => {
			if (next === unavailableModel) return false;
			model = next;
			return true;
		},
		appendEntry: (customType: string, data: (typeof entries)[number]["data"]) => entries.push({ type: "custom", customType, data }),
		registerCommand: (name: string, { handler }: { handler: Function }) => commands.set(name, handler),
		registerTool: ({ name, execute }: { name: string; execute: Function }) => tools.set(name, execute),
		sendUserMessage: async (text: string) => {
			if (rejectSend) {
				rejectSend = false;
				throw new Error("Prompt dropped");
			}
			prompt = text;
			promptModel = model;
			prompts.push(text);
		},
		zod: { object: (shape: object) => shape, string: () => schema, number: () => schema },
		events: {
			on: (name: string, handle: Function) => listeners.set(name, handle),
			emit: (_name: string, { action, payload, respond }: {
				action: string; payload: Record<string, string>; respond: (reply: object) => void;
			}) => {
				if (action === "plan-review" && available) {
					opened.push(payload.planContent);
					respond({ status: "handled", result: { reviewId: `review-${opened.length}` } });
				} else if (action === "review-status") {
					respond({ status: "handled", result: statuses.get(payload.reviewId) ?? { status: "pending" } });
				} else respond({ status: "unavailable" });
			},
		},
	} as never);
	const hook = (name: string, input: object = {}) => hooks.get(name)!(input, ctx);
	return {
		hook, entries, opened, statuses, notifications, prompts,
		command: (name: string, args = "") => commands.get(name)!(args, ctx),
		tool: (name: string, input: object, signal?: AbortSignal) => tools.get(name)!("tool", input, signal, undefined, ctx),
		blocked: async (toolName: string, input: object = {}) => (await hook("tool_call", { toolName, input }))?.block === true,
		startTurn: (text = prompt) => hook("before_agent_start", { prompt: text, systemPrompt: [] }),
		feedback: (decision: object) => listeners.get("plannotator:review-result")!(decision),
		approve: (field: string, timeout = false) => { approved = { [field]: "approve" }; timedOut = timeout; },
		setJobs: (count: number) => { jobs = count; },
		setIdle: (value: boolean) => { idle = value; },
		rejectNextSend: () => { rejectSend = true; },
		rewind: (length: number) => { branchEnd = length; },
		useSession: (id: string) => { sessionId = id; },
		setBrowser: (value: boolean) => { available = value; },
		approvals,
		useModel: (value: string) => { model = value; },
		setUnavailableModel: (value?: string) => { unavailableModel = value; },
		get model() { return model; },
		get prompt() { return prompt; },
		get promptModel() { return promptModel; },
	};
}

const EXPERIMENT = "explore_experiment";
const DRAFT = "explore_submit_draft";

test("Explore blocks alternate mutation and delegation, restores on resume, and leaves ordinary sessions alone", async () => {
	const s = session();
	await s.hook("session_start");
	for (const tool of ["write", "bash", "eval", "task"]) expect(await s.blocked(tool)).toBe(false);
	s.setJobs(1);
	await s.command("explore");
	expect(await s.blocked("write")).toBe(false);
	s.setJobs(0);
	await s.command("explore");
	for (const tool of ["bash", "eval", "task", "browser", "mcp__x_mutate", "grep", "plannotator_submit_plan", DRAFT]) {
		expect(await s.blocked(tool)).toBe(true);
	}
	expect(await s.blocked("read")).toBe(false);
	expect(await s.blocked("todo", { op: "init", items: ["Gather evidence"] })).toBe(false);
	expect(s.hook("before_subagent_spawn").block).toBe(true);
	await s.hook("session_shutdown");
	await s.hook("session_start");
	expect(await s.blocked("bash")).toBe(true);
	await s.command("explore", "off");
	expect(await s.blocked("write")).toBe(false);
});

test("Explore selects plan on entry and resume, and default on exit", async () => {
	const s = session();
	await s.hook("session_start");
	expect(s.model).toBe("manual");
	s.setUnavailableModel("plan-fixture");
	await s.command("explore");
	expect(await s.blocked("bash")).toBe(false);
	expect(s.notifications.at(-1)).toContain("@plan");
	s.setUnavailableModel();
	await s.command("explore");
	expect(s.model).toBe("plan-fixture");
	s.useModel("manual");
	await s.hook("session_start");
	expect(s.model).toBe("plan-fixture");
	await s.command("explore", "off");
	expect(s.model).toBe("default-fixture");
});

test.each(["/plan", "/plan Review the rollout", "/plan off"])("%s leaves Explore without consuming the command", async text => {
	const s = session();
	await s.hook("session_start");
	await s.command("explore");
	await s.hook("input", { text: "/planner" });
	expect(await s.blocked("bash")).toBe(true);
	expect(await s.hook("input", { text })).toBeUndefined();
	expect(await s.blocked("bash")).toBe(false);
	await s.hook("session_start");
	expect(await s.blocked("bash")).toBe(false);
});

test("discussion allows Markdown notes without opening a path to code or settings", async () => {
	const cwd = mkdtempSync(join(tmpdir(), "omp-explore-policy-"));
	onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
	writeFileSync(join(cwd, "notes.md"), "# Notes");
	writeFileSync(join(cwd, "code.ts"), "export {};");
	linkSync(join(cwd, "code.ts"), join(cwd, "hardlink.md"));
	symlinkSync("missing", join(cwd, "linked.md"));
	symlinkSync(tmpdir(), join(cwd, "outside"));

	const s = session(cwd);
	await s.hook("session_start");
	await s.command("explore");
	await s.startTurn();
	const write = (path: string) => s.blocked("write", { path, content: "# Evidence" });
	const edit = (paths: string[], operation = "PUT 1.=1:\n+# Revised") =>
		s.blocked("edit", { paths, input: paths.map(path => `[${path}#ABCD]\n${operation}`).join("\n") });

	expect(await write("docs/new.md")).toBe(false);
	expect(await write("docs/other.markdown")).toBe(false);
	expect(await edit(["notes.md", "docs/new.md"])).toBe(false);
	for (const path of [
		"../outside.md", "linked.md", "hardlink.md", "outside/notes.md", "AGENTS.md",
		".omp/notes.md", "code.ts", "cfg://setting.md", "~/notes.md", "@/notes.md", "notes\u00a0here.md",
	]) expect(await write(path)).toBe(true);
	expect(await edit(["notes.md", "code.ts"])).toBe(true);
	expect(await edit(["notes.md"], "MV code.ts")).toBe(true);
	expect(s.approvals).toHaveLength(0);
});

test("drafts save to .omp/plans; only approval of the current review starts its snapshot", async () => {
	const cwd = mkdtempSync(join(tmpdir(), "omp-explore-drafts-"));
	onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
	const s = session(cwd);
	const plans = join(cwd, ".omp", "plans");
	await s.hook("session_start");
	await s.command("explore");
	s.useModel("manual");
	await s.command("draft-plan", "rollout");
	expect(s.promptModel).toBe("plan-fixture");
	expect(await s.blocked(DRAFT)).toBe(true);
	await s.startTurn();
	expect(await s.blocked(EXPERIMENT)).toBe(true);
	expect(await s.blocked("write", { path: "notes.md", content: "# Notes" })).toBe(true);
	expect(await s.blocked("edit", { paths: ["notes.md"], input: "[notes.md#ABCD]\nPUT >1:\n+Notes" })).toBe(true);
	expect(s.approvals).toHaveLength(0);
	expect(await s.blocked(DRAFT)).toBe(false);
	await s.tool(DRAFT, { markdown: "# First plan" });
	const [firstFile] = readdirSync(plans);
	expect(readFileSync(join(plans, firstFile), "utf8")).toBe("# First plan");
	expect((await s.tool(DRAFT, { markdown: "# Duplicate" })).isError).toBe(true);
	await s.hook("agent_end");
	const firstPrompt = s.prompt;
	s.feedback({ reviewId: "unknown", approved: true });
	s.feedback({ reviewId: "review-1", approved: false, feedback: "Add rollback" });
	await s.startTurn("Research rollback");
	expect(s.hook("context", { messages: [] }).messages[0].content).toContain("Add rollback");
	expect(s.prompt).toBe(firstPrompt);
	expect(s.opened).toEqual(["# First plan"]);
	await s.command("draft-plan", "reopen");
	expect(s.opened).toEqual(["# First plan", "# First plan"]);
	expect(readdirSync(plans)).toEqual([firstFile]);
	s.useSession("session-b");
	await s.hook("session_switch");
	s.feedback({ reviewId: "review-2", approved: true, feedback: "Foreign" });
	expect(s.hook("context", { messages: [] })).toBeUndefined();
	s.useSession("session-a");
	s.statuses.set("review-2", { reviewId: "review-2", status: "completed", approved: false, feedback: "Reviewed" });
	await s.hook("session_switch");
	await s.command("draft-plan");
	await s.startTurn();
	const reference = s.hook("context", { messages: [] }).messages[0].content;
	expect(reference).toContain("Reviewed");
	expect(reference).toContain("# First plan");
	s.setBrowser(false);
	await s.tool(DRAFT, { markdown: "# Second plan" });
	await s.hook("agent_end");
	expect(s.entries.filter(entry => entry.customType === "dotfiles.explore.draft").map(entry =>
		typeof entry.data === "object" ? entry.data.markdown : undefined)).toEqual(["# First plan", "# Second plan"]);
	const [secondFile] = readdirSync(plans).filter(name => name !== firstFile);
	expect(readFileSync(join(plans, secondFile), "utf8")).toBe("# Second plan");
	s.setBrowser(true);
	await s.command("draft-plan", "reopen");
	expect(s.opened).toEqual(["# First plan", "# First plan", "# Second plan"]);
	await s.command("draft-plan");
	await s.hook("session_tree");
	await s.startTurn();
	expect(await s.blocked(DRAFT)).toBe(true);

	await s.command("draft-plan", "reopen");
	const beforeApproval = s.prompts.length;
	const beforeDecision = s.entries.length;
	s.feedback({ reviewId: "review-3", approved: true });
	expect(s.prompts).toHaveLength(beforeApproval);
	writeFileSync(join(plans, secondFile), "# Edited after review opened");
	s.setIdle(false);
	s.rejectNextSend();
	s.feedback({ reviewId: "review-4", approved: true, feedback: "Keep the rollback check" });
	expect(await s.blocked("bash")).toBe(true);
	expect(s.prompts).toHaveLength(beforeApproval);
	s.setIdle(true);
	await Bun.sleep(150);
	expect(s.prompts).toHaveLength(beforeApproval);
	expect(await s.blocked("bash")).toBe(true);
	expect(s.notifications.at(-1)).toContain("Run /draft-plan to retry");
	expect(s.model).toBe("plan-fixture");
	s.statuses.set("review-4", {
		reviewId: "review-4", status: "completed", approved: true, feedback: "Keep the rollback check",
	});
	s.setUnavailableModel("default-fixture");
	await s.command("draft-plan");
	await Bun.sleep(150);
	expect(s.prompts).toHaveLength(beforeApproval);
	expect(await s.blocked("bash")).toBe(true);
	expect(s.notifications.at(-1)).toContain("@default");
	s.setUnavailableModel();
	await s.command("draft-plan");
	await Bun.sleep(150);
	expect(s.promptModel).toBe("default-fixture");
	expect(s.prompt).toContain("# Second plan");
	expect(s.prompt).toContain("Keep the rollback check");
	expect(s.prompt).not.toContain("Edited after review opened");
	expect(await s.blocked("bash")).toBe(false);
	s.feedback({ reviewId: "review-4", approved: true });
	await s.hook("session_start");
	expect(s.prompts).toHaveLength(beforeApproval + 1);
	expect(await s.blocked("bash")).toBe(false);
	s.rewind(beforeDecision);
	s.statuses.set("review-4", { reviewId: "review-4", status: "completed", approved: true });
	await s.hook("session_tree");
	await Bun.sleep(0);
	expect(s.prompts).toHaveLength(beforeApproval + 1);
	expect(await s.blocked("bash")).toBe(true);
});

test("scratch approval, output bound, deadlines and cancellation clean up the scratch directory", async () => {
	const cwd = mkdtempSync(join(tmpdir(), "omp-explore-input-"));
	onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
	writeFileSync(join(cwd, "sample.txt"), "one\ntwo\n");
	const s = session(cwd);
	await s.hook("session_start");
	await s.command("explore");
	const denied = await s.tool(EXPERIMENT, { script: "printf should-not-run" });
	expect(denied.content[0].text).toBe("Experiment not approved.");
	const script = "printf 'scratch=%s\\n' \"$PWD\"; touch artifact; ";
	expect(s.approvals[0]).toContain("Limit: 15 seconds");
	s.approve("run", true);
	const deniedLong = await s.tool(EXPERIMENT, { script: "printf should-not-run", timeout_seconds: 120 });
	expect(deniedLong.content[0].text).toBe("Experiment not approved.");
	expect(s.approvals[1]).toContain("Limit: 120 seconds");
	s.approve("run");
	const normal = await s.tool(EXPERIMENT, {
		script: script + "wc -l < \"$EXPLORE_REPO/sample.txt\"; head -c 20000 /dev/zero | tr '\\000' x",
	});
	expect(normal.content[0].text).toMatch(/^[ \t]*2$/m);
	s.approve("run");
	const timedOut = await s.tool(EXPERIMENT, { script: script + "sleep 30 & wait", timeout_seconds: 1 });
	for (const entry of [normal, timedOut]) {
		const path = /^scratch=(.+)$/m.exec(entry.content[0].text)?.[1];
		expect(path).toBeDefined();
		expect(existsSync(path!)).toBe(false);
	}
	expect(normal.content[0].text).toContain("[Output truncated]");
	expect(timedOut.content[0].text).toContain("Experiment timed out.");
	s.approve("run");
	const controller = new AbortController();
	setTimeout(() => controller.abort(), 200);
	const cancelled = await s.tool(EXPERIMENT, { script: script + "sleep 30" }, controller.signal);
	expect(cancelled.content[0].text).toContain("Experiment cancelled.");
	expect(existsSync(/^scratch=(.+)$/m.exec(cancelled.content[0].text)![1])).toBe(false);
	expect(s.approvals).toHaveLength(5);
}, 20_000);
