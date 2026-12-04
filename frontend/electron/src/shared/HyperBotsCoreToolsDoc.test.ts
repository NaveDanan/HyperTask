import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HYPER_BOTS_CORE_DOMAINS } from './HyperBotsCoreTools';
import type { HyperBotsCoreToolInfo } from './HyperBotsCoreDomain';

// docs/HYPER_BOT_CORE_TOOLS.md lists every core domain and tool from the catalog. The list is generated here, so it
// cannot drift: this test fails when the doc's list differs. Refresh it with
//   HYPER_UPDATE_DOCS=1 npx vitest run src/shared/HyperBotsCoreToolsDoc.test.ts

const DOC = join(__dirname, '../../docs/HYPER_BOT_CORE_TOOLS.md');
const START = '<!-- core-tool-catalog:start — generated from the catalog by src/shared/HyperBotsCoreToolsDoc.test.ts; do not edit by hand -->';
const END = '<!-- core-tool-catalog:end -->';

const cell = (text: string) => text.replace(/\|/g, '\\|');
const approval = (tool: HyperBotsCoreToolInfo) => [
  tool.destructive ? 'destructive: asks every time unless explicitly allowed'
    : tool.requiresExplicitAllow ? 'asks every time unless explicitly allowed'
    : tool.access === 'read' ? 'asks at Supervised (once per turn)' : 'asks unless Full',
  ...(tool.scope ? [`not workspace-bound (${tool.scope} setting)`] : []),
].join('; ');

/** The catalog as Markdown: one section per domain (group id, label, summary) with a table of its tools. */
function hyperBotsCoreCatalogMarkdown(): string {
  const total = HYPER_BOTS_CORE_DOMAINS.reduce((sum, domain) => sum + Object.keys(domain.tools).length, 0);
  const lines = [`${HYPER_BOTS_CORE_DOMAINS.length} domains, ${total} tools.`, ''];
  for (const domain of HYPER_BOTS_CORE_DOMAINS) {
    lines.push(`### ${domain.label} (\`${domain.group}\`)`, '', `Summary sent to the model: ${cell(domain.summary)}.`, '',
      '| Tool | Access | Label (Bot settings, approval cards) | Default approval |', '| --- | --- | --- | --- |');
    for (const [name, tool] of Object.entries(domain.tools) as [string, HyperBotsCoreToolInfo][]) {
      lines.push(`| \`${name}\` | ${tool.access} | ${cell(tool.label)} | ${approval(tool)} |`);
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

describe('core-tool developer doc', () => {
  it('lists exactly the catalog’s domains and tools', () => {
    const generated = `${START}\n${hyperBotsCoreCatalogMarkdown()}\n${END}`;
    const doc = readFileSync(DOC, 'utf8').replace(/\r\n/g, '\n');
    const start = doc.indexOf(START.slice(0, 32)), end = doc.indexOf(END);
    expect(start, 'catalog start marker').toBeGreaterThan(0);
    expect(end, 'catalog end marker').toBeGreaterThan(start);
    const current = doc.slice(start, end + END.length);
    if (process.env.HYPER_UPDATE_DOCS && current !== generated) writeFileSync(DOC, doc.replace(current, generated));
    else expect(current).toBe(generated);
  });
});
