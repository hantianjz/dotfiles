import { stripVTControlCharacters } from 'node:util';
import { rexExecutable } from '../rex';

const MAX_BYTES = 16 * 1024;
const MAX_LINES = 80;

export async function readSnapshot(stream: ReadableStream<Uint8Array>) {
	// Rex streams its whole scrollback. Keep only the final bytes in memory.
	const tail = new Uint8Array(MAX_BYTES);
	let next = 0;
	let size = 0;
	let clipped = false;
	for await (const chunk of stream) {
		clipped ||= size + chunk.length > MAX_BYTES;
		size = Math.min(MAX_BYTES, size + chunk.length);
		if (chunk.length >= MAX_BYTES) {
			tail.set(chunk.subarray(chunk.length - MAX_BYTES));
			next = 0;
			continue;
		}
		const first = Math.min(chunk.length, MAX_BYTES - next);
		tail.set(chunk.subarray(0, first), next);
		tail.set(chunk.subarray(first), 0);
		next = (next + chunk.length) % MAX_BYTES;
	}
	const bytes = size < MAX_BYTES || next === 0 ? tail.subarray(0, size) : Buffer.concat([tail.subarray(next), tail.subarray(0, next)]);
	let start = 0;
	// A byte-truncated capture can start inside a UTF-8 sequence.
	if (clipped) while ((bytes[start] & 0xc0) === 0x80) start++;
	const text = stripVTControlCharacters(new TextDecoder().decode(bytes.subarray(start)))
		.replace(/\r\n/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')
		.trimEnd();
	const lines = text.split('\n');
	return { text: lines.slice(-MAX_LINES).join('\n'), clipped: clipped || lines.length > MAX_LINES };
}

export async function capturePane(block: string) {
	if (!/^block:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(block)) {
		throw new Error('Use Copy Block ID in Rex, then run /rex-read and paste the full block ID at the prompt.');
	}
	const proc = Bun.spawn([rexExecutable(), '--autostart=false', '--color=never', '--timeout=4s',
		'capture', '-s', block, '-b', block, '--format=text', '--trim', '--unwrap'], {
		stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 5000, killSignal: 'SIGKILL',
	});
	const [snapshot, stderr, exit] = await Promise.all([readSnapshot(proc.stdout), readSnapshot(proc.stderr), proc.exited]);
	if (exit !== 0) throw new Error(stderr.text.split('\n')[0].slice(0, 250) || 'Rex capture failed or timed out');
	if (!snapshot.text.trim()) throw new Error('Rex pane has no visible text');
	return snapshot;
}
