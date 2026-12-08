import { expect, test } from 'bun:test';
import { capturePane, readSnapshot } from '../ai/omp/rex-read/capture';

test('keeps only recent lines and removes terminal controls', async () => {
	const old = Array.from({ length: 95 }, (_, i) => `line ${i}\r\n`).join('');
	const stream = new Blob([old, '\x1b[31m\tlast\x1b[0m\x07\u202e\n\n']).stream();
	const { text, clipped } = await readSnapshot(stream);
	expect(clipped).toBe(true);
	expect(text.split('\n')).toEqual([...Array.from({ length: 79 }, (_, i) => `line ${i + 16}`), '\tlast']);
});

test('keeps the bounded UTF-8 tail when a long line crosses chunks', async () => {
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({ start(controller) {
		controller.enqueue(encoder.encode('old\n' + 'é'.repeat(9000)));
		controller.enqueue(encoder.encode('END\n'));
		controller.close();
	} });
	expect(await readSnapshot(stream)).toEqual({ text: 'é'.repeat(8190) + 'END', clipped: true });
});

test('rejects malformed targets instead of falling back to a focused pane', async () => {
	await expect(capturePane('')).rejects.toThrow('paste the full block ID');
	await expect(capturePane('block:1234')).rejects.toThrow('paste the full block ID');
	await expect(capturePane('--format=vt')).rejects.toThrow('paste the full block ID');
});
