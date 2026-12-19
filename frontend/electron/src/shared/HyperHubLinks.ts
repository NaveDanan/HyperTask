import type { HyperHubDate, HyperHubLinkSuggestion, HyperHubTaskView } from './HyperTaskHub';

export interface HyperHubIssueAlias { evidenceId: string; instance: string; key: string; url: string }
const urlKey = (url: URL) => JSON.stringify([url.origin, url.pathname]);

/** Build once per snapshot so mail, task excerpts and meetings share the same visible issues. */
export function hyperHubMentionResolver(issues: readonly HyperHubIssueAlias[]): (text: string) => string[] {
  if (!issues.length) return () => [];
  const byUrl = new Map<string, string[]>();
  const byKey = new Map<string, string[]>();
  const add = (index: Map<string, string[]>, key: string, id: string) => {
    const ids = index.get(key);
    if (ids) ids.push(id);
    else index.set(key, [id]);
  };
  if (issues.every(issue => issue.instance === issues[0].instance)) {
    for (const issue of issues) add(byKey, issue.key, issue.evidenceId);
  }
  for (const issue of issues) {
    try {
      add(byUrl, urlKey(new URL(issue.url)), issue.evidenceId);
    } catch {
      // Preserve the original scan's stopping point for a malformed cached alias.
      break;
    }
  }
  return text => {
    const ids = new Set<string>();
    // Consume whole URLs before matching bare keys. A key inside an unrelated URL is not a citation.
    const prose = text.replace(/https?:\/\/[^\s<>"']+/gi, raw => {
      try {
        const url = new URL(raw.replace(/[).,;!?]+$/, ''));
        if (!url.username && !url.password) {
          for (const id of byUrl.get(urlKey(url)) ?? []) ids.add(id);
        }
      } catch { /* Malformed text cannot resolve an issue. */ }
      return ' ';
    });
    if (byKey.size) {
      for (const key of prose.match(/\b[A-Z][A-Z0-9_]*-\d+\b/g) ?? []) {
        for (const id of byKey.get(key) ?? []) ids.add(id);
      }
    }
    return [...ids].sort();
  };
}
export const hyperHubPair = (a: string, b: string) => JSON.stringify([a, b].sort());
const dateKey = (date?: HyperHubDate) => date && (date.kind === 'instant' ? Date.parse(date.iso) : date.date + '/' + date.zone);
export function hyperHubLinkSuggestions(tasks: HyperHubTaskView[], negatives: Record<string, boolean>, aliases: string[]): HyperHubLinkSuggestion[] {
  const result: HyperHubLinkSuggestion[] = [];
  const names = new Set(aliases.map(a => a.toLowerCase()));
  const owner = (t: HyperHubTaskView) => t.people.some(p => p.role === 'owner' || (p.role === 'assignee' && names.has(p.name.toLowerCase())));
  const participants = (t: HyperHubTaskView) => t.people.filter(p => p.role === 'requester' || p.role === 'participant');
  const candidates = tasks.filter(t => t.state !== 'dismissed' && t.state !== 'done');
  const buckets = new Map<string, HyperHubTaskView[]>();
  for (const task of candidates) {
    const keys = participants(task).map(p => 'participant:' + p.id);
    if (task.due) keys.push('deadline:' + dateKey(task.due));
    for (const key of new Set(keys)) {
      const members = buckets.get(key) ?? [];
      members.push(task);
      buckets.set(key, members);
    }
  }
  const visited = new Set<string>();
  for (const members of buckets.values()) for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) {
    const [a, b] = members[j].reviewSpan && !members[i].reviewSpan ? [members[j], members[i]] : [members[i], members[j]];
    const key = hyperHubPair(a.id, b.id);
    if (visited.has(key) || negatives[key]) continue;
    visited.add(key);
    const sharedOwner = owner(a) && owner(b), sharedProject = a.projectId && a.projectId === b.projectId;
    if (!sharedOwner && !sharedProject) continue;
    if (Math.abs(Date.parse((a.createdAt ?? a.firstSeenAt).iso) - Date.parse((b.createdAt ?? b.firstSeenAt).iso)) > 7 * 86400000) continue;
    const deadline = !!a.due && dateKey(a.due) === dateKey(b.due);
    const people = participants(a).filter(p => participants(b).some(q => q.id === p.id));
    if (!deadline && !people.length) continue;
    result.push({ targetId: a.id, otherTaskId: b.id, facts: [
      ...(sharedOwner ? ['Same owner'] : []), ...(sharedProject ? ['Project: ' + a.projectId] : []), 'Within seven days',
      ...(deadline ? ['Same deadline'] : []), ...people.map(p => 'Participant: ' + p.name),
    ] });
  }
  return result;
}

/** A merge overlays the original assignments. Splitting removes only that overlay. */
export interface HyperHubMerge { from: string; into: string }
export function hyperHubMergedIds(merges: Record<string, HyperHubMerge>) {
  const parents = new Map(Object.values(merges).map(m => [m.from, m.into]));
  return (id: string) => {
    const visited = new Set<string>();
    while (parents.has(id) && !visited.has(id)) { visited.add(id); id = parents.get(id)!; }
    return id;
  };
}
