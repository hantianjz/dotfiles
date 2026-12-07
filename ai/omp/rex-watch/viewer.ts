import { constants, openSync, closeSync, fstatSync, readSync, realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';

export const LIMIT = 256 * 1024;
export const plain = (s: string) => s.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
export const label = (s: string) => plain(s).replace(/\s+/g, ' ').trim().slice(0, 96);

export function source(root: string, file: string) {
	const path = resolve(file);
	if (!path.startsWith(realpathSync(root) + sep) || realpathSync(path) !== path) throw new Error('Transcript is outside the selected artifact directory');
	const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	if (fstatSync(fd).isFile()) return fd;
	closeSync(fd);
	throw new Error('Not a regular transcript');
}

export function records(data: Buffer) {
	return data.toString('utf8').split('\n').flatMap(line => {
		try { return [JSON.parse(line) as unknown]; } catch { return []; }
	});
}

export function object(value: unknown): Record<string, unknown> {
	return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

const fileTools: Record<string, true> = { read: true, edit: true, write: true };
// Extensionless names can have read selectors, but opaque URIs are not file targets.
const uriTarget = /:\/\/|(?:^|;)\s*[a-z][a-z\d+-]+:(?!(?:raw|conflicts|-?\d+(?:[-+,]\d+)*)(?:[:;]|$))/i;
const nativeNotFound = /^ENOENT: no such file or directory,/;
const readNotFound = new RegExp(`${nativeNotFound.source}|^Path '.+' not found$|^File not found: `);

function fileTarget(args: unknown) {
	const path = object(args).path;
	if (typeof path !== 'string') return '';
	const target = label(path);
	return uriTarget.test(target) ? '' : target;
}

function fileFailure(message: Record<string, unknown>) {
	if (object(message.details).errorKind === 'file_not_found') return 'file not found';
	const part = Array.isArray(message.content) ? object(message.content[0]) : {};
	if (part.type !== 'text' || typeof part.text !== 'string') return '';
	if (part.text.startsWith('EACCES: permission denied,')) return 'permission denied';
	const notFound = message.toolName === 'read' ? readNotFound : nativeNotFound;
	return notFound.test(part.text) ? 'file not found' : '';
}

function renderCall(value: unknown): string[] {
	const part = object(value);
	if (part.type === 'text' && typeof part.text === 'string') return [plain(part.text.slice(0, 4096))];
	if (part.type !== 'toolCall' || typeof part.name !== 'string') return [];
	const target = Object.hasOwn(fileTools, part.name) ? fileTarget(part.arguments) : '';
	return [`Tool: ${label(part.name)}${target ? ` · ${target}` : ''}`];
}

export function render(value: unknown): string[] {
	const entry = object(value);
	const m = entry.type === 'message' ? object(entry.message) : {};
	if (m.role === 'toolResult' && typeof m.toolName === 'string') {
		const hint = m.isError && Object.hasOwn(fileTools, m.toolName) ? fileFailure(m) : '';
		return [`${m.isError ? 'Error' : 'OK'}: ${label(m.toolName)}${hint ? ` · ${hint}` : ''}`];
	}
	if (m.role !== 'assistant' || !Array.isArray(m.content)) return [];
	return m.content.slice(0, 32).flatMap(renderCall);
}

export class Transcript {
	#identity = '';
	#offset = 0;
	#partial = Buffer.alloc(0);
	#skip = false;
	#checkpoint = Buffer.alloc(0);

	constructor(private transcriptId?: string) {}

	read(root: string, file: string) {
		const fd = source(root, file);
		try {
			const stat = fstatSync(fd);
			const identity = `${stat.dev}:${stat.ino}`;
			const checkpoint = Buffer.alloc(this.#checkpoint.length);
			const reset = this.#identity !== identity || stat.size < this.#offset ||
				(checkpoint.length > 0 && (readSync(fd, checkpoint, 0, checkpoint.length, this.#offset - checkpoint.length) !== checkpoint.length || !checkpoint.equals(this.#checkpoint)));
			if (reset) {
				if (this.transcriptId) {
					const head = Buffer.alloc(32 * 1024);
					const entries = records(head.subarray(0, readSync(fd, head, 0, head.length, 0))).map(object);
					if (!entries.some(entry => entry.type === 'session' && entry.id === this.transcriptId)) throw new Error('Transcript identity changed');
				}
				this.#identity = identity;
				this.#offset = Math.max(0, stat.size - LIMIT);
				this.#partial = Buffer.alloc(0);
				this.#checkpoint = Buffer.alloc(0);
				this.#skip = false;
				if (this.#offset > 0) {
					const previous = Buffer.alloc(1);
					this.#skip = readSync(fd, previous, 0, 1, this.#offset - 1) !== 1 || previous[0] !== 10;
				}
			}
			const size = Math.min(LIMIT, Math.max(0, stat.size - this.#offset));
			if (!size) return [];
			const buf = Buffer.allocUnsafe(size);
			const count = readSync(fd, buf, 0, size, this.#offset);
			this.#offset += count;
			if (count) this.#checkpoint = Buffer.from(buf.subarray(Math.max(0, count - 64), count));
			const data = this.#partial.length ? Buffer.concat([this.#partial, buf.subarray(0, count)]) : buf.subarray(0, count);
			const lines: Buffer[] = [];
			let start = 0;
			for (let end = data.indexOf(10); end !== -1; end = data.indexOf(10, start)) {
				if (!this.#skip && end - start <= LIMIT) lines.push(data.subarray(start, end));
				this.#skip = false;
				start = end + 1;
			}
			this.#skip ||= data.length - start > LIMIT;
			this.#partial = this.#skip ? Buffer.alloc(0) : Buffer.from(data.subarray(start));
			return (reset ? lines.slice(-100) : lines).flatMap(records);
		} finally { closeSync(fd); }
	}
}

if (import.meta.main) {
	const [root, file, title, transcriptId] = process.argv.slice(2);
	const terminal = Bun.spawnSync(['/bin/stty', '-echo', '-echonl', '-isig', '-ixon', '-icanon'], { stdin: 'inherit' });
	if (terminal.exitCode !== 0) throw new Error('Could not disable viewer terminal input signals');
	console.log(`Rex Watch · ${label(title)} · saved activity only`);
	const transcript = new Transcript(transcriptId);
	let unavailable = false;
	for (;;) {
		try {
			for (const entry of transcript.read(root, file)) for (const line of render(entry)) console.log(line);
			unavailable = false;
		} catch {
			if (!unavailable) console.log('Transcript unavailable; waiting for the same path.');
			unavailable = true;
		}
		await Bun.sleep(750);
	}
}
