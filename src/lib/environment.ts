import { z } from 'zod';

const variable = z.object({
	name: z
		.string()
		.regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
		.max(253),
	value: z
		.string()
		.max(8192)
		.refine((value) => !value.includes('\0'))
});
export const environmentSchema = z
	.array(variable)
	.max(100)
	.refine(
		(rows) => new Set(rows.map((row) => row.name)).size === rows.length,
		'Variable names must be unique.'
	)
	.refine(
		(rows) => new TextEncoder().encode(JSON.stringify(rows)).byteLength <= 65536,
		'Environment variables must fit within 64 KiB.'
	);
export type EnvironmentVariable = z.infer<typeof variable>;

// Keep ordinary values literal. Quote multiline values and leading quotes so a
// copy/paste round trip cannot turn part of a value into another assignment.
export function formatEnvironment(rows: EnvironmentVariable[]) {
	return rows
		.map(({ name, value }) => `${name}=${/^"|[\r\n]/.test(value) ? JSON.stringify(value) : value}`)
		.join('\n');
}

export function previewEnvironmentPaste(text: string, rows: EnvironmentVariable[]) {
	if (text.length > 70000) return { error: 'Paste up to 64 KiB of variables at a time.' };
	const current = rows.filter(({ name, value }) => name || value);
	if (!environmentSchema.safeParse(current).success)
		return { error: 'Fix invalid or duplicate rows in the list before pasting.' };
	const merged = new Map(current.map(({ name, value }) => [name, value]));
	const lines = new Map<string, number>();
	const updated: string[] = [];
	let added = 0;
	for (const [index, line] of text.split(/\r\n?|\n/).entries()) {
		if (!line.trim() || line.trimStart().startsWith('#')) continue;
		const number = index + 1;
		const separator = line.indexOf('=');
		if (separator < 0) return { error: `Line ${number} needs a KEY=VALUE pair.` };
		const name = line.slice(0, separator).trim();
		if (!variable.shape.name.safeParse(name).success)
			return { error: `Line ${number} needs a valid variable name.` };
		if (lines.has(name))
			return { error: `Line ${number} repeats the name on line ${lines.get(name)}.` };
		lines.set(name, number);
		let value = line.slice(separator + 1);
		if (value.startsWith('"')) {
			try {
				value = JSON.parse(value);
			} catch {
				return { error: `Check the double quotes and escapes on line ${number}.` };
			}
		}
		if (!variable.shape.value.safeParse(value).success)
			return { error: `Line ${number} exceeds 8,192 characters or contains a null byte.` };
		if (!merged.has(name)) added++;
		else if (merged.get(name) !== value) updated.push(name);
		merged.set(name, value);
		if (merged.size > 100) return { error: 'An app can have up to 100 variables.' };
	}
	if (!lines.size) return { error: 'Enter at least one KEY=VALUE pair.' };
	const variables = Array.from(merged, ([name, value]) => ({ name, value }));
	if (!environmentSchema.safeParse(variables).success)
		return { error: 'The combined variables exceed 64 KiB.' };
	return { variables, added, updated };
}
