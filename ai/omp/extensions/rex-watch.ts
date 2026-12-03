import type { ExtensionAPI } from '@oh-my-pi/pi-coding-agent';
import { closeSync, constants, fstatSync, readdirSync, readSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { type Agent, Layout, paneTitle, rexCommand } from '../rex-watch/layout';
import { label, object, records, source } from '../rex-watch/viewer';

function savedAgents(root: string, parent: string) {
	const candidates: (Agent & { updated: number; transcriptId: string; search: string })[] = [];
	const header = Buffer.alloc(32 * 1024);
	function visit(directory: string, prefix: string, parentFile: string) {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			if (!entry.isFile() || !entry.name.endsWith('.jsonl') || entry.name.startsWith('__advisor')) continue;
			const file = join(directory, entry.name);
			const name = basename(file, '.jsonl');
			const id = prefix + name;
			let fd: number;
			try { fd = source(root, file); } catch { continue; }
			try {
				const entries = records(header.subarray(0, readSync(fd, header, 0, header.length, 0))).map(object);
				const session = entries.find(row => row.type === 'session');
				if (typeof session?.id !== 'string' || (session.parentSession !== parentFile && session.parentSession !== parent)) continue;
				const message = entries.map(row => object(row.message)).find(row => row.role === 'user');
				const text = typeof message?.content === 'string' ? message.content : Array.isArray(message?.content)
					? message.content.map(object).find(part => part.type === 'text')?.text : undefined;
				const task = entries.find(row => row.type === 'session_init')?.task;
				const title = entries.find(row => row.type === 'title')?.title;
				const detail = typeof task === 'string' ? task : typeof text === 'string' ? text : '';
				const summary = detail.replace(/^Complete the assignment below,\s*thoroughly:\s*/i, '').replace(/^# Target\s*/i, '');
				candidates.push({
					id, file, transcriptId: session.id, search: detail.slice(0, 4096),
					title: label(typeof title === 'string' && title.trim() ? title : summary) || id,
					updated: fstatSync(fd).mtimeMs, status: 'Saved',
				});
			} finally { closeSync(fd); }
			const nested = file.slice(0, -6);
			try { if (realpathSync(nested) === nested) visit(nested, `${id}.`, file); } catch (error) {
				if (!['ENOENT', 'ENOTDIR'].includes(String(object(error).code))) throw error;
			}
		}
	}
	visit(root, '', parent);
	return candidates;
}

export default function rexWatch(pi: ExtensionAPI) {
	const states = new Map<string, { status: string; title?: string }>();
	const watched = new Map<string, { id: string; target: string; block: string; title: string; status: string }>();
	let activeSession: string | undefined;
	let selecting = false;
	const lifecycle: Record<string, string> = { started: 'Running', completed: 'Done', failed: 'Failed', idle: 'Idle', parked: 'Parked', aborted: 'Aborted' };

	pi.events.on('task:subagent:lifecycle', (value: unknown) => {
		const event = object(value);
		const status = typeof event.status === 'string' ? lifecycle[event.status] : undefined;
		if (!activeSession || typeof event.sessionFile !== 'string' || !status) return;
		const title = typeof event.description === 'string' ? label(event.description) : undefined;
		states.set(event.sessionFile, { status, title: title || states.get(event.sessionFile)?.title });
	});

	pi.on('session_start', (_event, ctx) => {
		if (ctx.agent.kind !== 'main' || ctx.mode !== 'tui') return;
		activeSession = ctx.sessionManager.getSessionId();
		ctx.setInterval(() => {
			if (!watched.size) return;
			const running = new Set(ctx.getAsyncJobSnapshot()?.running.filter(job => job.type === 'task').map(job => job.id));
			for (const [file, pane] of watched) {
				const state = states.get(file);
				const status = state?.status ?? (running.has(pane.id) ? 'Running' : 'Saved');
				const title = state?.title ?? pane.title;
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
		if (ctx.agent.kind !== 'main') return;
		activeSession = ctx.sessionManager.getSessionId();
		states.clear();
		watched.clear();
	});

	pi.registerCommand('rex-watch', {
		description: 'Watch a saved subagent transcript in Rex',
		handler: async (query, ctx) => {
			if (selecting) return;
			selecting = true;
			try {
				if (ctx.mode !== 'tui' || ctx.agent.kind !== 'main') throw new Error('Run /rex-watch in the main interactive Omp session');
				const origin = process.env.REX_BLOCK;
				if (!origin?.startsWith('block:')) throw new Error('Run Omp inside a Rex pane to use /rex-watch');
				const file = ctx.sessionManager.getSessionFile();
				const session = ctx.sessionManager.getSessionId();
				if (!file) throw new Error('Rex Watch needs a saved Omp session');
				const rex = rexCommand();
				const { session_id: target } = rex<{ session_id: string }>('session', 'inspect', origin, '--json');
				if (!target) throw new Error('Originating Rex pane is not available');
				let root: string;
				try { root = realpathSync(file.slice(0, -6)); } catch (error) {
					if (object(error).code === 'ENOENT') throw new Error('No saved subagent transcripts in this session');
					throw error;
				}
				const candidates = savedAgents(root, file);
				if (!candidates.length) throw new Error('No saved subagent transcripts in this session');
				const running = new Set(ctx.getAsyncJobSnapshot()?.running.filter(job => job.type === 'task').map(job => job.id));
				for (const agent of candidates) {
					const state = states.get(agent.file);
					agent.status = state?.status ?? (running.has(agent.id) ? 'Running' : 'Saved');
					agent.title = state?.title ?? agent.title;
				}
				const filter = (query.trim() || await ctx.ui.input('Filter agents (leave empty to show all)'))?.trim().toLowerCase();
				if (filter === undefined) return;
				const matches = candidates.filter(agent => `${agent.id} ${agent.title} ${agent.search}`.toLowerCase().includes(filter));
				if (!matches.length) throw new Error('No saved subagents match that filter');
				matches.sort((a, b) => Number(b.status === 'Running') - Number(a.status === 'Running') || b.updated - a.updated);
				const layout = new Layout(rex, target);
				let visible: Set<string>;
				try {
					const blocks = new Set(layout.blocks().map(block => block.block_id));
					visible = new Set(layout.panes(session).filter(pane => blocks.has(pane.block)).map(pane => pane.agent));
				} finally { layout.close(); }
				const options = new Map(matches.map(agent => {
					const recency = agent.status === 'Saved' ? ` · saved ${new Date(agent.updated).toLocaleString()}` : '';
					return [`${visible.has(agent.id) ? 'Open · ' : ''}${agent.id}${recency} · ${paneTitle(agent.title, agent.status)}`, agent] as const;
				}));
				const choice = await ctx.ui.select('Watch subagent in Rex', [...options.keys()]);
				if (!choice) return;
				const agent = options.get(choice);
				if (!agent || ctx.sessionManager.getSessionId() !== session || ctx.sessionManager.getSessionFile() !== file) throw new Error('Omp session changed; run /rex-watch again');
				closeSync(source(root, agent.file));
				const bun = Bun.which('bun');
				if (!bun) throw new Error('Bun executable not found');
				const viewer = join(dirname(realpathSync(import.meta.path)), '..', 'rex-watch', 'viewer.ts');
				const placement = new Layout(rex, target);
				try {
					agent.status = states.get(agent.file)?.status ?? (ctx.getAsyncJobSnapshot()?.running.some(job => job.type === 'task' && job.id === agent.id) ? 'Running' : 'Saved');
					const block = placement.watch(origin, session, agent, [bun, viewer, root, agent.file, agent.title, agent.transcriptId]);
					watched.set(agent.file, { id: agent.id, target, block, title: agent.title, status: agent.status });
				} finally { placement.close(); }
			} catch (error) { ctx.ui.notify(`Rex Watch: ${error instanceof Error ? error.message : String(error)}`, 'warning'); }
			finally { selecting = false; }
		},
	});
}
