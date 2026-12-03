export function rexExecutable() {
	const rex = Bun.which('rex', { PATH: process.env.REX_BIN_DIR ?? '' }) ?? Bun.which('rex');
	if (!rex) throw new Error('Rex CLI not found');
	return rex;
}
