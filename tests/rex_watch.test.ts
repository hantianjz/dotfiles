import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

test('renders safe assistant text and tool names, not payloads or reasoning', () => {
	expect(render({ type: 'message', message: { role: 'assistant', content: [
		{ type: 'text', text: 'hello\u0007\u001b' }, { type: 'thinking', thinking: 'hidden' },
		{ type: 'toolCall', name: 'read', arguments: 'hidden' },
	] } })).toEqual(['hello', 'Tool: read']);
	expect(render({ type: 'message', message: { role: 'toolResult', toolName: 'read', isError: true, content: 'hidden' } })).toEqual(['Error: read']);
});

test('shared placement recovers lost replies, separates session identities and reuses moved viewers', () => {
	const root = scratch();
	const blocks: Block[] = [{ block_id: 'origin', window_id: 'main', label: 'Omp' }];
	const agent: Agent = { id: 'Worker', title: 'Task', file: '', status: 'Running' };
	const focused: string[] = [];
	let creates = 0;
	let lose = true;
	let hide = false;
	let refuse = false;
	const rex: Rex = <T>(...args: string[]) => {
		if (args[0] === 'focus') { focused.push(args[3]); return undefined as T; }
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
		expect(b.watch('origin', 'omp-a', agent, [])).toBe('pane-1');
		focused.length = 0;
		refuse = true;
		expect(() => b.watch('origin', 'omp-b', agent, [])).toThrow('split limit');
		expect(b.watch('origin', 'omp-b', agent, [])).toBe('pane-2');
		expect(blocks[1].window_id).toBe(blocks[2].window_id);
		blocks[1].window_id = 'moved';
		expect(b.watch('origin', 'omp-a', agent, [])).toBe('pane-1');
		expect(focused).toEqual(['pane-1']);
		delete blocks[2].window_id;
		expect(a.watch('origin', 'omp-b', agent, [])).toBe('pane-3');
		expect(blocks[3].window_id).toBe('watch-3');
	} finally { b.close(); a.close(); }
});
