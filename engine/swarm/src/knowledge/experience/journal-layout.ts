import type { Candidate } from './experience.ts';

export const journalFolder = (id: string) => /^[A-Za-z0-9-]{1,128}(?![\s\S])/.test(id) ? `pi-${id}` : undefined;
export const isJournalFolder = (folder: string) => folder.startsWith('pi-') && journalFolder(folder.slice(3)) === folder;
export const generatedIssue = /^(?:case-[a-f0-9]{32}|\d{3,5}-[a-z0-9-]{1,48})\.md$/i;
const literal = (text: string) => text.replace(/\s+/gu, ' ').trim().replace(/[&<>\[\]`*_~|\\!]/g, c => `&#${c.charCodeAt(0)};`);
const labels = { open: 'открыто', unverified: 'не проверено', verified: 'исправлено и проверено', superseded: 'заменено' };

export function nextIssue(names: string[], title: string) {
 const highest = names.reduce((max, name) => Math.max(max, Number(/^(\d+)[-.]/.exec(name)?.[1] ?? 0)), 0);
 if (highest >= 99999) throw Error('issue number limit');
 const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40).replace(/-$/g, '') || 'issue';
 return `${String(highest + 1).padStart(3, '0')}-${slug}.md`;
}

export function issueSummary(c: Candidate) {
 const fields = [
  ['Проблема', c.problem], ['Решение', c.decision || 'не принято'], ['Статус', labels[c.status]],
  ['Симптомы', c.symptoms.join('; ')], ['Причина', `${c.cause.certainty === 'confirmed' ? 'указана как подтверждённая' : 'не подтверждена'}: ${c.cause.text}`],
  ['Попытки', c.failedApproaches.join('; ')], ['Исправление', c.fix], ['Проверки', c.checks.join(', ')],
  ['Вывод и ограничения', c.lesson], ['Источник', `${c.date}; ${c.project}; ${c.taskId} r${c.taskRevision}; ${c.artifact}; ${c.receipt}`],
 ];
 return `## ${literal(c.title)}\n\n` + fields.filter(([, value]) => value).map(([field, value]) => `**${field}:** ${literal(value)}`).join('\n\n');
}

export const indexLine = (file: string, c: Candidate) => `- [${file}](${file}) — ${literal(c.problem).slice(0, 180)}; ${literal(c.decision).slice(0, 180) || 'решение не принято'}; ${labels[c.status]}`;
export const indexHeader = (session: string, project: string) => `# Журнал решений Pi\n\nСессия: ${session}\n\nПроект: ${project}\n\nНазначение: принятые решения и значимые открытые вопросы.\n\n`;
