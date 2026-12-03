import { Database } from 'bun:sqlite';
import { mkdirSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export type Block = { block_id: string; label: string; window_id?: string };
export type Agent = { id: string; file: string; title: string; status: string };
export type Rex = <T>(...args: string[]) => T;
type Pane = { agent: string; session: string; block: string; title: string };
type Pending = { session: string; agent: string; marker: string; tab: number; title: string };

export class RexError extends Error {
	get rejected() { return /\bstatus=4\d\d\b/.test(this.message); }
}

export function rexCommand(): Rex {
	const rex = Bun.which('rex', { PATH: process.env.REX_BIN_DIR ?? '' }) ?? Bun.which('rex');
	if (!rex) throw new Error('Rex CLI not found');
	return <T>(...args: string[]): T => {
		const result = Bun.spawnSync([rex, '--autostart=false', '--timeout=2s', ...args], { timeout: 3000 });
		if (result.exitCode !== 0) throw new RexError(result.stderr.toString().trim() || 'Rex request did not complete');
		const text = result.stdout.toString().trim();
		return (text && args[0] !== 'focus' ? JSON.parse(text) : undefined) as T;
	};
}

export function stateDirectory() {
	return join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'omp-rex-watch');
}

export class Layout {
	#db: Database;
	#lock: Database;

	constructor(private rex: Rex, private target: string, directory = stateDirectory()) {
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		const stat = lstatSync(directory);
		if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) throw new Error('Rex Watch state directory must be private');
		this.#lock = new Database(join(directory, 'lock.sqlite'));
		try {
			this.#lock.run('PRAGMA busy_timeout=1500');
			this.#db = this.#lock.transaction(() => {
				const db = new Database(join(directory, 'layout.sqlite'));
				try {
					db.exec(`CREATE TABLE IF NOT EXISTS tab (rex TEXT PRIMARY KEY, window TEXT NOT NULL);
						CREATE TABLE IF NOT EXISTS pane (rex TEXT, session TEXT, agent TEXT, block TEXT NOT NULL, title TEXT NOT NULL, PRIMARY KEY (rex, session, agent));
						CREATE TABLE IF NOT EXISTS pending (rex TEXT PRIMARY KEY, session TEXT, agent TEXT, marker TEXT, tab INTEGER, title TEXT);`);
					return db;
				} catch (error) { db.close(); throw error; }
			}).immediate();
		} catch (error) { this.#lock.close(); throw error; }
	}

	close() { this.#db.close(); this.#lock.close(); }

	#api<T>(method: string, args: object = {}): T {
		return this.rex('api', 'call', '-s', this.target, method, JSON.stringify(args));
	}

	blocks(): Block[] {
		return this.#api<{ blocks: Block[] }>('session.list_blocks').blocks.filter(block => block.window_id);
	}

	panes(session: string) {
		return this.#db.query<Pane, [string, string]>('SELECT * FROM pane WHERE rex=? AND session=?').all(this.target, session);
	}

	setLabel(block: string, title: string) {
		this.#api('session.set_block_label', { block_id: block, label: title });
	}

	#record(pending: Pending, pane: Block) {
		this.#db.transaction(() => {
			if (pending.tab) this.#db.run('INSERT OR REPLACE INTO tab VALUES (?,?)', [this.target, pane.window_id!]);
			this.#db.run('INSERT OR REPLACE INTO pane VALUES (?,?,?,?,?)', [this.target, pending.session, pending.agent, pane.block_id, pending.title]);
			this.#db.run('DELETE FROM pending WHERE rex=?', [this.target]);
		})();
		this.setLabel(pane.block_id, pending.title);
	}

	watch(origin: string, session: string, agent: Agent, command: string[]) {
		return this.#lock.transaction(() => {
			const blocks = this.blocks();
			if (!blocks.some(block => block.block_id === origin)) throw new Error('Originating Rex pane is no longer in this session');
			const pending = this.#db.query<Pending, [string]>('SELECT * FROM pending WHERE rex=?').get(this.target);
			if (pending) {
				const recovered = blocks.find(block => block.label === pending.marker);
				if (recovered) this.#record(pending, recovered);
				else throw new Error('Previous Rex placement is unconfirmed. No duplicate pane was created.');
			}
			const visible = new Set(blocks.map(block => block.block_id));
			for (const pane of this.#db.query<Pane, [string]>('SELECT * FROM pane WHERE rex=?').all(this.target)) {
				if (!visible.has(pane.block)) this.#db.run('DELETE FROM pane WHERE rex=? AND block=?', [this.target, pane.block]);
			}
			const existing = this.panes(session).find(pane => pane.agent === agent.id);
			const title = paneTitle(agent.title, agent.status);
			if (existing) {
				this.setLabel(existing.block, title);
				this.rex('focus', '-s', this.target, existing.block);
				return existing.block;
			}
			const saved = this.#db.query<{ window: string }, [string]>('SELECT window FROM tab WHERE rex=?').get(this.target);
			const window = blocks.find(block => block.window_id === saved?.window)?.window_id;
			if (saved && !window) this.#db.run('DELETE FROM tab WHERE rex=?', [this.target]);
			const method = window ? 'session.new_split' : 'session.new_window';
			const schema = this.rex<{ input_schema: { properties: object } }>('api', 'describe', method, '--json');
			const key = randomUUID();
			const marker = `rex-watch-${key}`;
			const operation = { session, agent: agent.id, marker, tab: window ? 0 : 1, title };
			this.#db.run('INSERT INTO pending VALUES (?,?,?,?,?,?)', [this.target, session, agent.id, marker, operation.tab, title]);
			let result: { block_ids: string[]; window_id?: string };
			try {
				result = this.#api(method, {
					...(window ? { window_id: window, direction: blocks.filter(b => b.window_id === window).length % 2 ? 'horizontal' : 'vertical', side: 'after' } : { window_label: 'Rex Watch' }),
					...('idempotency_key' in schema.input_schema.properties ? { idempotency_key: key } : {}),
					focus: false,
					layout: { block: { flavor: 'com.superlogical.terminal.shell', label: marker, options: { shell: 'none', command } } },
				});
			} catch (error) {
				const recovered = this.blocks().find(block => block.label === marker);
				if (recovered) { this.#record(operation, recovered); return recovered.block_id; }
				if (error instanceof RexError && error.rejected) this.#db.run('DELETE FROM pending WHERE rex=?', [this.target]);
				throw error;
			}
			const block = result.block_ids[0];
			this.#record(operation, { block_id: block, window_id: window ?? result.window_id, label: marker });
			return block;
		}).immediate();
	}
}

export const paneTitle = (title: string, status: string) => `[${status}] ${title}`;
