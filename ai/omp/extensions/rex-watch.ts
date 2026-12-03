import type { ExtensionAPI, ExtensionContext } from '@oh-my-pi/pi-coding-agent';
import { closeSync, fstatSync, readdirSync, readSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { type Agent, Layout, paneTitle, type Rex, rexCommand } from '../rex-watch/layout';
import { label, object, records, source } from '../rex-watch/viewer';

type SavedAgent = Agent & { argument: string; updated: number; transcriptId: string; search: string };
type WatchSession = { file: string; session: string; origin: string; rex: Rex; target: string };

function taskText(entries: Record<string, unknown>[]) {
	const task = entries.find(row => row.type === 'session_init')?.task;
	if (typeof task === 'string') return task;
	const content = entries.map(row => object(row.message)).find(row => row.role === 'user')?.content;
	if (typeof content === 'string') return content;
	if (!Array.isArray(content)) return '';
	const text = content.map(object).find(part => part.type === 'text')?.text;
	return typeof text === 'string' ? text : '';
}

function savedAgents(parent: string, seen?: ReadonlySet<string>) {
	let root: string;
	try { root = realpathSync(parent.slice(0, -6)); } catch (error) {
		if (object(error).code === 'ENOENT') return;
		throw error;
	}
	const candidates: SavedAgent[] = [];
	let header: Buffer | undefined;
	function readAgent(file: string, id: string, parentFile: string): SavedAgent | undefined {
		let fd: number;
		try { fd = source(root, file); } catch { return; }
		try {
			header ??= Buffer.allocUnsafe(32 * 1024);
			const entries = records(header.subarray(0, readSync(fd, header, 0, header.length, 0))).map(object);
			const session = entries.find(row => row.type === 'session');
			if (typeof session?.id !== 'string') return;
			if (session.parentSession !== parentFile && session.parentSession !== parent) return;
			const detail = taskText(entries);
			const title = entries.find(row => row.type === 'title')?.title;
			const summary = detail.replace(/^Complete the assignment below,\s*thoroughly:\s*/i, '').replace(/^# Target\s*/i, '');
			return {
				id, file, transcriptId: session.id, search: detail.slice(0, 4096),
				argument: /^(on|off)$/.test(id) ? `agent:${id}` : id,
				title: label(typeof title === 'string' && title.trim() ? title : summary) || id,
				updated: fstatSync(fd).mtimeMs, status: 'Saved',
			};
		} finally { closeSync(fd); }
	}

	function visit(directory: string, prefix: string, parentFile: string) {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			if (!entry.isFile() || !entry.name.endsWith('.jsonl') || entry.name.startsWith('__advisor')) continue;
			const file = join(directory, entry.name);
			const id = prefix + basename(file, '.jsonl');
			if (!seen?.has(file)) {
				const agent = readAgent(file, id, parentFile);
				if (!agent) continue;
				candidates.push(agent);
			}
			const nested = file.slice(0, -6);
			try { if (realpathSync(nested) === nested) visit(nested, `${id}.`, file); } catch (error) {
				if (!['ENOENT', 'ENOTDIR'].includes(String(object(error).code))) throw error;
			}
		}
	}
	visit(root, '', parent);
	return { root, candidates };
}

function connect(ctx: ExtensionContext): WatchSession {
	const origin = process.env.REX_BLOCK;
	if (!origin?.startsWith('block:')) throw new Error('Run Omp inside a Rex pane to use /rex-watch');
	const file = ctx.sessionManager.getSessionFile();
	if (!file) throw new Error('Rex Watch needs a saved Omp session');
	const rex = rexCommand();
	const { session_id: target } = rex<{ session_id: string }>('session', 'inspect', origin, '--json');
	if (!target) throw new Error('Originating Rex pane is not available');
	return { file, session: ctx.sessionManager.getSessionId(), origin, rex, target };
}

function runningTasks(ctx: ExtensionContext) {
	return new Set(ctx.getAsyncJobSnapshot()?.running.filter(job => job.type === 'task').map(job => job.id));
}

async function chooseAgent(ctx: ExtensionContext, scope: WatchSession, candidates: SavedAgent[], query: string) {
	const exact = candidates.find(agent => agent.argument === query);
	if (exact) return exact;
	const filter = (query || await ctx.ui.input('Filter agents (leave empty to show all)'))?.trim().toLowerCase();
	if (filter === undefined) return;
	const matches = candidates.filter(agent => agent.search.includes(filter));
	if (!matches.length) throw new Error('No saved subagents match that filter');
	const layout = new Layout(scope.rex, scope.target);
	let visible: Set<string>;
	try {
		const blocks = new Set(layout.blocks().map(block => block.block_id));
		visible = new Set(layout.panes(scope.session).filter(pane => blocks.has(pane.block)).map(pane => pane.agent));
	} finally { layout.close(); }
	const options = new Map(matches.map(agent => {
		const recency = agent.status === 'Saved' ? ` · saved ${new Date(agent.updated).toLocaleString()}` : '';
		return [`${visible.has(agent.id) ? 'Open · ' : ''}${agent.id}${recency} · ${paneTitle(agent.title, agent.status)}`, agent] as const;
	}));
	const choice = await ctx.ui.select('Watch subagent in Rex', [...options.keys()]);
	if (!choice) return;
	return options.get(choice);
}

export default function rexWatch(pi: ExtensionAPI) {
	const states = new Map<string, { status: string; title?: string }>();
	const watched = new Map<string, { id: string; target: string; block: string; title: string; status: string }>();
	let interactive: ExtensionContext | undefined;
	let automatic: (WatchSession & { seen: Set<string> }) | undefined;
	let selecting = false;
	const lifecycle: Record<string, string> = { started: 'Running', completed: 'Done', failed: 'Failed', idle: 'Idle', parked: 'Parked', aborted: 'Aborted' };

	function agentState(agent: { id: string; title: string }, file: string, running: ReadonlySet<string>) {
		const state = states.get(file);
		return { status: state?.status ?? (running.has(agent.id) ? 'Running' : 'Saved'), title: state?.title ?? agent.title };
	}

	function listAgents(ctx: ExtensionContext) {
		const file = ctx.sessionManager.getSessionFile();
		if (!file) return;
		const found = savedAgents(file);
		if (!found?.candidates.length) return;
		const running = runningTasks(ctx);
		for (const agent of found.candidates) {
			Object.assign(agent, agentState(agent, agent.file, running));
			agent.search = `${agent.argument} ${agent.title} ${agent.search}`.toLowerCase();
		}
		found.candidates.sort((a, b) => Number(b.status === 'Running') - Number(a.status === 'Running') || b.updated - a.updated);
		return found;
	}

	function openAgents(scope: WatchSession, root: string, agents: SavedAgent[], running: ReadonlySet<string>, seen?: Set<string>) {
		const bun = Bun.which('bun');
		if (!bun) throw new Error('Bun executable not found');
		const viewer = join(dirname(realpathSync(import.meta.path)), '..', 'rex-watch', 'viewer.ts');
		const placement = new Layout(scope.rex, scope.target);
		try {
			for (const agent of agents) {
				closeSync(source(root, agent.file));
				const state = agentState(agent, agent.file, running);
				const { block, reused } = placement.watch(scope.origin, scope.session, { ...agent, ...state },
					[bun, viewer, root, agent.file, state.title, agent.transcriptId]);
				if (!seen && reused) scope.rex('focus', '-s', scope.target, block);
				watched.set(agent.file, { id: agent.id, target: scope.target, block, ...state });
				seen?.add(agent.file);
			}
		} finally { placement.close(); }
	}

	function watchNewAgents(scope: WatchSession & { seen: Set<string> }, running: ReadonlySet<string>) {
		const found = savedAgents(scope.file, scope.seen);
		if (found?.candidates.length) openAgents(scope, found.root, found.candidates, running, scope.seen);
	}

	pi.events.on('task:subagent:lifecycle', (value: unknown) => {
		const event = object(value);
		const status = typeof event.status === 'string' ? lifecycle[event.status] : undefined;
		if (!interactive || typeof event.sessionFile !== 'string' || !status) return;
		const title = typeof event.description === 'string' ? label(event.description) : undefined;
		states.set(event.sessionFile, { status, title: title || states.get(event.sessionFile)?.title });
	});

	pi.on('session_start', (_event, ctx) => {
		if (ctx.agent.kind !== 'main' || ctx.mode !== 'tui') return;
		if (!process.env.REX_BLOCK?.startsWith('block:')) return;
		interactive = ctx;
		ctx.setInterval(() => {
			if (!automatic && !watched.size) return;
			const running = runningTasks(ctx);
			if (automatic) {
				try { watchNewAgents(automatic, running); } catch (error) {
					automatic = undefined;
					ctx.ui.notify(`Rex Watch stopped opening panes: ${error instanceof Error ? error.message : String(error)}`, 'warning');
				}
			}
			for (const [file, pane] of watched) {
				const { status, title } = agentState(pane, file, running);
				if (status === pane.status && title === pane.title) continue;
				try {
					rexCommand()('api', 'call', '-s', pane.target, 'session.set_block_label', JSON.stringify({ block_id: pane.block, label: paneTitle(title, status) }));
					pane.status = status;
					pane.title = title;
				} catch (error) {
					if (object(error).message?.toString().includes('not_found')) watched.delete(file);
				}
			}
		}, 1000);
	});
	pi.on('session_switch', (_event, ctx) => {
		if (!interactive || ctx.agent.kind !== 'main') return;
		interactive = ctx;
		automatic = undefined;
		states.clear();
		watched.clear();
	});

	pi.registerCommand('rex-watch', {
		description: 'Watch a saved subagent in Rex, or use on/off for automatic panes',
		getArgumentCompletions: prefix => {
			if (!interactive) return null;
			try {
				const found = listAgents(interactive);
				const filter = prefix.trim().toLowerCase();
				return found?.candidates.filter(agent => agent.search.includes(filter)).map(agent => ({
					value: agent.argument, label: label(agent.id), description: paneTitle(agent.title, agent.status),
				})) ?? null;
			} catch { return null; }
		},
		handler: async (query, ctx) => {
			if (selecting) return;
			selecting = true;
			try {
				if (ctx.mode !== 'tui' || ctx.agent.kind !== 'main') throw new Error('Run /rex-watch in the main interactive Omp session');
				const action = query.trim();
				if (action === 'off') {
					automatic = undefined;
					ctx.ui.notify('Automatic Rex Watch is off');
					return;
				}
				if (action === 'on' && automatic) {
					ctx.ui.notify('Automatic Rex Watch is already on');
					return;
				}
				const scope = connect(ctx);
				if (action === 'on') {
					const next = { ...scope, seen: new Set<string>() };
					watchNewAgents(next, runningTasks(ctx));
					automatic = next;
					ctx.ui.notify('Automatic Rex Watch is on');
					return;
				}

				const found = listAgents(ctx);
				if (!found) throw new Error('No saved subagent transcripts in this session');
				const agent = await chooseAgent(ctx, scope, found.candidates, action);
				if (!agent) return;
				if (ctx.sessionManager.getSessionId() !== scope.session || ctx.sessionManager.getSessionFile() !== scope.file) {
					throw new Error('Omp session changed; run /rex-watch again');
				}
				openAgents(scope, found.root, [agent], runningTasks(ctx));
			} catch (error) { ctx.ui.notify(`Rex Watch: ${error instanceof Error ? error.message : String(error)}`, 'warning'); }
			finally { selecting = false; }
		},
	});
}
