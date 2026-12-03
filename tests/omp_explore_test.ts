import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import explore from "../ai/omp/extensions/explore";

function session() {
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
	let approvals = 0;
	let approved = false;
	let available = true;
	let jobs = 0;
	let sessionId = "session-a";
	const schema = { min: () => schema, max: () => schema, trim: () => schema };
	const ctx = {
		agent: { kind: "main" }, hasUI: true, cwd: process.cwd(),
		isIdle: () => true,
		hasPendingMessages: () => false,
		getAsyncJobSnapshot: () => ({ running: Array(jobs).fill({}) }),
		sessionModes: { getState: () => ({ plan: { status: "inactive" } }) },
		sessionManager: { getBranch: () => entries, getSessionId: () => sessionId, getSessionFile: () => "saved.jsonl" },
		ui: {
			setStatus: () => {},
			notify: (message: string) => notifications.push(message),
			formDialog: async () => { approvals++; return { data: approved ? { run: "approve" } : {} }; },
		},
	};
	explore({
		on: (name: string, handler: Function) => hooks.set(name, handler),
		getCommands: () => [],
		getAllTools: () => [
			{ name: "read", sourceInfo: { source: "builtin" } },
			{ name: "grep", sourceInfo: { source: "extension" } },
		],
		getActiveTools: () => active,
		setActiveTools: async (next: string[]) => { active = next; },
		appendEntry: (customType: string, data: (typeof entries)[number]["data"]) => entries.push({ type: "custom", customType, data }),
		registerCommand: (name: string, { handler }: { handler: Function }) => commands.set(name, handler),
		registerTool: ({ name, execute }: { name: string; execute: Function }) => tools.set(name, execute),
		sendUserMessage: async (text: string) => { prompt = text; },
		zod: { object: (shape: object) => shape, string: () => schema },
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
		hook, entries, opened, statuses, notifications,
		command: (name: string, args = "") => commands.get(name)!(args, ctx),
		tool: (name: string, input: object, signal?: AbortSignal) => tools.get(name)!("tool", input, signal, undefined, ctx),
		blocked: (toolName: string) => hook("tool_call", { toolName })?.block === true,
		startTurn: (text = prompt) => hook("before_agent_start", { prompt: text, systemPrompt: [] }),
		feedback: (decision: object) => listeners.get("plannotator:review-result")!(decision),
		approve: () => { approved = true; },
		setJobs: (count: number) => { jobs = count; },
		useSession: (id: string) => { sessionId = id; },
		setBrowser: (value: boolean) => { available = value; },
		get approvals() { return approvals; },
		get prompt() { return prompt; },
	};
}

const EXPERIMENT = "explore_experiment";
const DRAFT = "explore_submit_draft";

test("Explore blocks mutation and delegation, restores on resume, and leaves ordinary sessions alone", async () => {
	const s = session();
	await s.hook("session_start");
	for (const tool of ["write", "bash", "eval", "task"]) expect(s.blocked(tool)).toBe(false);
	s.setJobs(1);
	await s.command("explore");
	expect(s.blocked("write")).toBe(false);
	s.setJobs(0);
	await s.command("explore");
	for (const tool of ["write", "edit", "bash", "eval", "task", "browser", "mcp__x_mutate", "grep", "plannotator_submit_plan", DRAFT]) {
		expect(s.blocked(tool)).toBe(true);
	}
	expect(s.blocked("read")).toBe(false);
	expect(s.hook("before_subagent_spawn").block).toBe(true);
	await s.hook("session_shutdown");
	await s.hook("session_start");
	expect(s.blocked("bash")).toBe(true);
	await s.command("explore", "off");
	expect(s.blocked("write")).toBe(false);
});

test("one user command grants one draft; feedback, approvals, switches and reopen never revise or run it", async () => {
	const s = session();
	await s.hook("session_start");
	await s.command("explore");
	await s.command("draft-plan", "rollout");
	expect(s.blocked(DRAFT)).toBe(true);
	await s.startTurn();
	expect(s.blocked(EXPERIMENT)).toBe(true);
	expect(s.blocked(DRAFT)).toBe(false);
	await s.tool(DRAFT, { markdown: "# First plan" });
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
	s.useSession("session-b");
	await s.hook("session_switch");
	s.feedback({ reviewId: "review-2", approved: true, feedback: "Foreign" });
	expect(s.hook("context", { messages: [] })).toBeUndefined();
	s.useSession("session-a");
	s.statuses.set("review-2", { reviewId: "review-2", status: "completed", approved: true, feedback: "Reviewed" });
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
	s.setBrowser(true);
	await s.command("draft-plan", "reopen");
	expect(s.opened).toEqual(["# First plan", "# First plan", "# Second plan"]);
	await s.command("draft-plan");
	await s.hook("session_tree");
	await s.startTurn();
	expect(s.blocked(DRAFT)).toBe(true);
});

test("scratch approval, output bound, deadlines and cancellation clean up the scratch directory", async () => {
	const s = session();
	await s.hook("session_start");
	await s.command("explore");
	const denied = await s.tool(EXPERIMENT, { script: "printf should-not-run" });
	expect(denied.content[0].text).toBe("Experiment not approved.");
	s.approve();
	const script = "printf 'scratch=%s\\n' \"$PWD\"; touch artifact; ";
	const [normal, timedOut] = await Promise.all([
		s.tool(EXPERIMENT, { script: script + "head -c 20000 /dev/zero | tr '\\000' x" }),
		s.tool(EXPERIMENT, { script: script + "sleep 30 & wait" }),
	]);
	for (const entry of [normal, timedOut]) {
		const path = /^scratch=(.+)$/m.exec(entry.content[0].text)?.[1];
		expect(path).toBeDefined();
		expect(existsSync(path!)).toBe(false);
	}
	expect(normal.content[0].text).toContain("[Output truncated]");
	expect(timedOut.content[0].text).toContain("Experiment timed out.");
	const controller = new AbortController();
	setTimeout(() => controller.abort(), 200);
	const cancelled = await s.tool(EXPERIMENT, { script: script + "sleep 30" }, controller.signal);
	expect(cancelled.content[0].text).toContain("Experiment cancelled.");
	expect(existsSync(/^scratch=(.+)$/m.exec(cancelled.content[0].text)![1])).toBe(false);
	expect(s.approvals).toBe(4);
}, 20_000);
