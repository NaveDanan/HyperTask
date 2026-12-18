import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { HYPER_BOT_ARTIFACT_TEMPLATE_TOOLS, HYPER_BOT_ARTIFACT_TOOLS, HYPER_BOT_FILE_TOOLS, HYPER_BOTS_TOOLS, hyperBotsAlwaysAsk } from '@shared/HyperBots';
import { HyperOutlookLogo, HyperJiraLogo, HyperBotToolLogo } from './HyperBotBrandLogos';
import { hyperBotToolProvider } from './HyperBotToolProvider';
import { HyperBotToolsForm } from './HyperBotTools';
import { HYPER_BOTS_DEFAULT_SETTINGS as settings } from '@shared/HyperBots';

it('maps every catalog tool by its group, including Outlook calendar and mail', () => {
  const expected = { 'outlook-calendar': 'outlook', 'outlook-mail': 'outlook', jira: 'jira', 'hypertask-projects': 'hypertask', newsletter: 'newsletter', 'bot-files': 'files', vault: 'vault', 'core-workspace': 'hypertask', 'live-excel': 'excel' };
  // Every core-tool domain (core-workspace, core-documents, …) is HyperTask's own.
  for (const [name, tool] of Object.entries(HYPER_BOTS_TOOLS)) expect(hyperBotToolProvider(name)).toBe(tool.group.startsWith('core-') ? 'hypertask' : expected[tool.group as keyof typeof expected]);
});
it('does not guess a logo for unknown or prototype tool names', () => {
  for (const name of ['', 'outlook_unknown', 'jira_unknown', '__proto__', 'constructor', 'toString']) {
    expect(hyperBotToolProvider(name)).toBeNull();
    expect(renderToStaticMarkup(<HyperBotToolLogo tool={name} />)).toBe('');
  }
});
it('keeps repeated SVG instances decorative and all gradient references unique', () => {
  const html = renderToStaticMarkup(<><HyperOutlookLogo /><HyperOutlookLogo size={16} className="custom-logo" /><HyperJiraLogo /><HyperJiraLogo size={16} /></>);
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(match => match[1]);
  expect(ids).toHaveLength(8);
  expect(new Set(ids).size).toBe(ids.length);
  const references = [...html.matchAll(/url[(]#([^)]+)[)]/g)];
  expect(references).toHaveLength(12);
  for (const match of references) expect(ids).toContain(match[1]);
  expect(html.match(/aria-hidden="true"/g)).toHaveLength(4);
  expect(html.match(/focusable="false"/g)).toHaveLength(4);
  expect(html).toContain('width="14" height="14"');
  expect(html).toContain('width="16" height="16"');
  expect(html).toContain('hb-brand-logo custom-logo');
});
it('decorates each available tool row and labels its approval switch', () => {
  const bot = settings.bots[0]!;
  const html = renderToStaticMarkup(<HyperBotToolsForm settings={settings} bot={bot} onChange={() => {}} />);
  expect(html.match(/\bhb-brand-logo\b/g)).toHaveLength(bot.tools.length + HYPER_BOT_FILE_TOOLS.length + HYPER_BOT_ARTIFACT_TOOLS.length + HYPER_BOT_ARTIFACT_TEMPLATE_TOOLS.length);
  for (const name of bot.tools) {
    const label = 'aria-label="Ask before: ' + HYPER_BOTS_TOOLS[name].label + '"';
    if (hyperBotsAlwaysAsk(name)) expect(html).not.toContain(label);
    else expect(html).toContain(label);
  }
  for (const name of [...HYPER_BOT_FILE_TOOLS, ...HYPER_BOT_ARTIFACT_TOOLS, ...HYPER_BOT_ARTIFACT_TEMPLATE_TOOLS]) expect(html).toContain('aria-label="Enable ' + HYPER_BOTS_TOOLS[name].label.toLowerCase() + '"');
});
