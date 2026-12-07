import { afterEach, expect, onTestFinished, spyOn, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import rexWatch from '../ai/omp/extensions/rex-watch';
import { type Agent, type Block, Layout, type Rex, RexError } from '../ai/omp/rex-watch/layout';
import { LIMIT, render, Transcript } from '../ai/omp/rex-watch/viewer';

const dirs: string[] = [];
function scratch() {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rex-watch-test-')));
	dirs.push(dir);
	return dir;
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true }); });

test('bounded tail follows partial records, skips huge lines, and reads a replacement', () => {
	const root = scratch();
	const file = join(root, 'child.jsonl');
	writeFileSync(file, 'x'.repeat(LIMIT) + '\n' + Array.from({ length: 102 }, (_, i) => `${i}\n`).join('') + '{"step":');
	const view = new Transcript();
	expect(view.read(root, file)).toEqual(Array.from({ length: 100 }, (_, i) => i + 2));
	appendFileSync(file, '2}\n' + 'x'.repeat(LIMIT + 1));
	expect(view.read(root, file)).toEqual([{ step: 2 }]);
	appendFileSync(file, '\n3\n');
	expect(view.read(root, file)).toEqual([3]);
	writeFileSync(file + '.new', '4\n');
	renameSync(file + '.new', file);
	expect(view.read(root, file)).toEqual([4]);
	writeFileSync(file, '5\n');
	expect(view.read(root, file)).toEqual([5]);
});

test('refuses replacement transcripts for a different agent', () => {
	const root = scratch();
	const file = join(root, 'child.jsonl');
	writeFileSync(file, '{"type":"session","id":"original"}\n');
	const view = new Transcript('original');
	expect(view.read(root, file)).toHaveLength(1);
	writeFileSync(file + '.new', '{"type":"session","id":"different"}\n');
	renameSync(file + '.new', file);
	expect(() => view.read(root, file)).toThrow('Transcript identity changed');
});

test('renders assistant text and explicit file targets without other arguments or reasoning', () => {
	expect(render({ type: 'message', message: { role: 'assistant', content: [
		{ type: 'text', text: 'hello\u0007\u001b' },
		{ type: 'thinking', thinking: 'PRIVATE_REASONING' },
		{ type: 'toolCall', name: 'read', arguments: { path: 'README:raw:1-3' } },
		{ type: 'toolCall', name: 'edit', arguments: { path: 'src/config.ts', old_string: 'PRIVATE_OLD', new_string: 'PRIVATE_NEW' } },
		{ type: 'toolCall', name: 'edit', arguments: { input: '*** Begin Patch\nPRIVATE_PATCH\n*** End Patch' } },
		{ type: 'toolCall', name: 'write', arguments: { path: 'docs/settings.md', content: 'PRIVATE_FILE' } },
		{ type: 'toolCall', name: 'bash', arguments: { path: 'PRIVATE_PATH', command: 'echo PRIVATE_COMMAND' } },
	] } })).toEqual([
		'hello', 'Tool: read · README:raw:1-3', 'Tool: edit · src/config.ts',
		'Tool: edit', 'Tool: write · docs/settings.md', 'Tool: bash',
	]);
});

test.each([
	[{}, 'Tool: read'],
	[{ path: ['PRIVATE_PATH'] }, 'Tool: read'],
	[{ path: '\u0007\u001b \n' }, 'Tool: read'],
	[{ path: `src/a\u0007\u001b\u202e\n${'b'.repeat(100)}PRIVATE_SUFFIX` }, `Tool: read · src/a ${'b'.repeat(90)}`],
	[{ path: 'src/a;https://example.test/?token=PRIVATE_TOKEN' }, 'Tool: read'],
	[{ path: 'data:text/plain,PRIVATE_URI' }, 'Tool: read'],
])('bounds and sanitizes file targets (%j)', (args, expected) => {
	const call = { type: 'toolCall', name: 'read', arguments: args };
	expect(render({ type: 'message', message: { role: 'assistant', content: [call] } })).toEqual([expected]);
});

test.each([
	['read', true, {}, "Path 'PRIVATE_PATH' not found", 'Error: read · file not found'],
	['read', true, {}, 'File not found: PRIVATE_PATH.ipynb', 'Error: read · file not found'],
	['read', true, {}, "EACCES: permission denied, open 'PRIVATE_PATH'", 'Error: read · permission denied'],
	['edit', true, { errorKind: 'file_not_found' }, 'PRIVATE_RESULT', 'Error: edit · file not found'],
	['write', true, {}, "ENOENT: no such file or directory, open 'PRIVATE_PATH'", 'Error: write · file not found'],
	['read', true, {}, 'Documentation file not found: PRIVATE_RESULT', 'Error: read'],
	['edit', true, { errorKind: 'unseen_lines' }, 'PRIVATE_RESULT', 'Error: edit'],
	['read', false, {}, "Path 'PRIVATE_RESULT' not found", 'OK: read'],
	['bash', true, {}, "EACCES: permission denied, open 'PRIVATE_PATH'", 'Error: bash'],
])('renders only fixed hints for saved tool results (%#)', (toolName, isError, details, text, expected) => {
	const message = { role: 'toolResult', toolName, isError, details, content: [{ type: 'text', text }] };
	expect(render({ type: 'message', message })).toEqual([expected]);
});

test('shared placement recovers lost replies, separates session identities and reuses moved viewers', () => {
	const root = scratch();
	const blocks: Block[] = [{ block_id: 'origin', window_id: 'main', label: 'Omp' }];
	const agent: Agent = { id: 'Worker', title: 'Task', file: '', status: 'Running' };
	let creates = 0;
	let lose = true;
	let hide = false;
	let refuse = false;
	const rex: Rex = <T>(...args: string[]) => {
		if (args[1] === 'describe') return { input_schema: { properties: { idempotency_key: {} } } } as T;
		if (args[4] === 'session.list_blocks') {
			if (hide) { hide = false; return { blocks: blocks.slice(0, -1) } as T; }
			return { blocks } as T;
		}
		const input = JSON.parse(args[5]);
		if (args[4] === 'session.set_block_label') {
			blocks.find(block => block.block_id === input.block_id)!.label = input.label;
			return {} as T;
		}
		if (refuse) { refuse = false; throw new RexError('split limit (status=409 code=conflict)'); }
		const block_id = `pane-${++creates}`;
		const window_id = input.window_id ?? `watch-${creates}`;
		expect(input.focus).toBe(false);
		expect(input.idempotency_key).toBeTruthy();
		blocks.push({ block_id, window_id, label: input.layout.block.label });
		if (lose) { lose = false; hide = true; throw new RexError('connection lost'); }
		return { block_ids: [block_id], window_id } as T;
	};
	const a = new Layout(rex, 'rex', root);
	const b = new Layout(rex, 'rex', root);
	try {
		expect(() => a.watch('origin', 'omp-a', agent, [])).toThrow('connection lost');
		expect(b.watch('origin', 'omp-a', agent, [])).toEqual({ block: 'pane-1', reused: true });
		refuse = true;
		expect(() => b.watch('origin', 'omp-b', agent, [])).toThrow('split limit');
		expect(b.watch('origin', 'omp-b', agent, [])).toEqual({ block: 'pane-2', reused: false });
		expect(blocks[1].window_id).toBe(blocks[2].window_id);
		blocks[1].window_id = 'moved';
		expect(b.watch('origin', 'omp-a', agent, [])).toEqual({ block: 'pane-1', reused: true });
		delete blocks[2].window_id;
		expect(a.watch('origin', 'omp-b', agent, [])).toEqual({ block: 'pane-3', reused: false });
		expect(blocks[3].window_id).toBe('watch-3');
	} finally { b.close(); a.close(); }
});

function mockRex(origin: string) {
	const blocks: Block[] = [{ block_id: origin, window_id: 'main', label: 'Omp' }];
	const focus: string[] = [];
	const spawned: string[] = [];
	const reply = (value?: object) => ({ exitCode: 0, stdout: Buffer.from(value ? JSON.stringify(value) : '') });
	const which = spyOn(Bun, 'which').mockImplementation(name => `/fixture/${name}`);
	const spawn = spyOn(Bun, 'spawnSync').mockImplementation(((argv: string[]) => {
		const [command, method, , target, operation, json] = argv.slice(3);
		if (command === 'session' && method === 'inspect') return reply({ session_id: 'rex' });
		if (command === 'focus') { focus.push(target); return reply(); }
		if (method === 'describe') return reply({ input_schema: { properties: {} } });
		if (operation === 'session.list_blocks') return reply({ blocks });
		const input = JSON.parse(json);
		if (operation === 'session.set_block_label') {
			blocks.find(block => block.block_id === input.block_id)!.label = input.label;
			return reply({});
		}
		expect(input.focus).toBe(false);
		const block_id = `viewer-${spawned.length}`;
		const window_id = input.window_id ?? 'watch';
		spawned.push(input.layout.block.options.command[3]);
		blocks.push({ block_id, window_id, label: input.layout.block.label });
		return reply({ block_ids: [block_id], window_id });
	}) as typeof Bun.spawnSync);
	onTestFinished(() => { which.mockRestore(); spawn.mockRestore(); });
	return { blocks, focus, spawned };
}

function watchFixture() {
	const root = scratch();
	const origin = 'block:origin';
	const rex = mockRex(origin);
	const hooks = new Map<string, Function>();
	const commands = new Map<string, { handler: Function; getArgumentCompletions: (prefix: string) => { value: string; description: string }[] | null }>();
	let tick!: () => void;
	let session = 'omp-a';
	const file = () => join(root, `${session}.jsonl`);
	function save(name: string, parent = file(), task = '') {
		const dir = parent.slice(0, -6);
		mkdirSync(dir, { recursive: true });
		const transcript = join(dir, `${name}.jsonl`);
		writeFileSync(transcript, [
			{ type: 'session', id: name, parentSession: parent },
			{ type: 'session_init', task },
		].map(row => JSON.stringify(row)).join('\n') + '\n');
		return transcript;
	}
	const previousBlock = process.env.REX_BLOCK;
	const previousState = process.env.XDG_STATE_HOME;
	process.env.REX_BLOCK = origin;
	process.env.XDG_STATE_HOME = root;
	onTestFinished(() => {
		if (previousBlock === undefined) delete process.env.REX_BLOCK; else process.env.REX_BLOCK = previousBlock;
		if (previousState === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = previousState;
	});
	const picks: string[][] = [];
	const ctx = {
		mode: 'tui', agent: { kind: 'main' },
		sessionManager: { getSessionId: () => session, getSessionFile: file },
		setInterval: (callback: () => void) => { tick = callback; },
		getAsyncJobSnapshot: () => ({ running: [{ type: 'task', id: 'worker' }] }),
		ui: { select: async (_title: string, options: string[]) => { picks.push(options); return options[0]; }, notify: () => {} },
	};
	rexWatch({
		events: { on: () => {} },
		on: (name: string, handler: Function) => hooks.set(name, handler),
		registerCommand: (name: string, options: Parameters<typeof commands.set>[1]) => commands.set(name, options),
	} as never);
	const watch = commands.get('rex-watch')!;
	hooks.get('session_start')!({}, ctx);
	return {
		...rex, save, picks, command: (query: string) => watch.handler(query, ctx),
		complete: watch.getArgumentCompletions, tick: () => tick(),
		switchSession: (next: string) => { session = next; hooks.get('session_switch')!({}, ctx); },
	};
}

test('automatic watch backfills saved agents and follows new nested agents without taking focus', async () => {
	const { save, command, tick, spawned, blocks, focus } = watchFixture();

	const worker = save('worker');
	const saved = save('saved');
	await command('worker');
	await command('on');
	expect(spawned).toEqual([worker, saved]);
	expect(blocks.slice(1).map(block => block.label)).toEqual(['[Running] worker', '[Saved] saved']);
	expect(focus).toEqual([]);
	const late = save('nested', worker);
	tick();
	expect(spawned).toEqual([worker, saved, late]);
	expect(blocks.slice(1).map(block => block.window_id)).toEqual(['watch', 'watch', 'watch']);

	await command('worker');
	expect(focus).toEqual(['viewer-0']);
});

test('automatic watch starts before any transcripts, honors off, and resets on session switch', async () => {
	const { save, command, tick, spawned, blocks, switchSession } = watchFixture();
	await command('on');
	const first = save('first');
	tick();
	expect(spawned).toEqual([first]);

	blocks.pop();
	tick();
	expect(spawned).toEqual([first]);
	const second = save('second');
	tick();
	await command('off');
	const afterOff = save('after-off');
	tick();
	expect(spawned).toEqual([first, second]);
	expect(blocks.slice(1).map(block => block.block_id)).toEqual(['viewer-1']);
	await command('on');
	expect(spawned.slice(2).sort()).toEqual([afterOff, first].sort());

	save('before-switch');
	switchSession('omp-b');
	tick();
	expect(spawned).toHaveLength(4);
});

test('composer suggests matching subagents and submits an exact choice without the picker', async () => {
	const { save, complete, command, spawned, picks, switchSession } = watchFixture();
	expect(complete('')).toBeNull();
	const worker = save('worker', undefined, 'Review the login flow');
	const nested = save('nested', worker, 'Review the login tests');
	const reserved = save('on', undefined, 'Check automatic mode');

	const choices = complete('LOGIN')!;
	expect(choices.map(({ value, description }) => [value, description])).toEqual([
		['worker', '[Running] Review the login flow'],
		['worker.nested', '[Saved] Review the login tests'],
	]);
	await command(choices[0].value);
	await command(complete('automatic')![0].value);
	expect(spawned).toEqual([worker, reserved]);
	expect(picks).toEqual([]);
	await command('login tests');
	expect(spawned).toEqual([worker, reserved, nested]);
	expect(picks).toHaveLength(1);

	switchSession('omp-b');
	expect(complete('login')).toBeNull();
	save('new-agent', undefined, 'Review login again');
	expect(complete('login')!.map(choice => choice.value)).toEqual(['new-agent']);
});
