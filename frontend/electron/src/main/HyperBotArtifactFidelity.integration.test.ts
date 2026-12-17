/** Optional private fixtures: generate a report with scripts/HyperOfficeFidelity.py and set HYPER_OFFICE_FIDELITY_REPORT. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { HyperArtifactBridge } from './HyperArtifactBridge';
import { hyperBotArtifactTools } from './HyperBotArtifactTools';
import { HyperBotWorkspace } from './HyperBotWorkspace';

const reportPath = process.env.HYPER_OFFICE_FIDELITY_REPORT;
const withoutText = (xml: string) => xml.replace(/(<((?:w|a):t)(?:\s[^>]*)?>)[\s\S]*?(<\/\2>)/g, '$1__TEXT__$3');

it.skipIf(!reportPath)('preserves private Word and PowerPoint fixtures through the real bot inspect/edit tools', async () => {
  const report: { fixtures: { input: string; format: 'docx' | 'pptx' }[] } = JSON.parse(fs.readFileSync(reportPath!, 'utf8'));
  expect(report.fixtures.length).toBeGreaterThan(0);
  for (const [index, fixture] of report.fixtures.entries()) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hyper-office-fidelity-integration-'));
    try {
      const workspace = new HyperBotWorkspace(root);
      const scope = { kind: 'bot', botId: 'scout' } as const;
      const sourceName = `reference.${fixture.format}`;
      const original = fs.readFileSync(fixture.input);
      workspace.createInScope(scope, sourceName, original, fixture.format);
      const tools = hyperBotArtifactTools(workspace, new HyperArtifactBridge());
      const inspect = tools.find(tool => tool.name === 'bot_artifact_inspect')!;
      const edit = tools.find(tool => tool.name === 'bot_artifact_edit')!;
      const signal = new AbortController().signal;
      const options = { botId: 'scout', delivery: null };
      const extracted = await inspect.run(inspect.parse({ name: sourceName, action: 'extract' }), signal, null, options) as { result: { text: string } };
      const line = extracted.result.text.split('\n').find(value => !value.startsWith('=====') && /[0-9]/.test(value) && value.length >= 3 && value.length <= 500);
      expect(line, `fixture ${index} has editable numeric text`).toBeTruthy();
      const oldText = line!;
      for (const identity of [true, false]) {
        const outputName = identity ? `unchanged.${fixture.format}` : `edited.${fixture.format}`;
        const newText = identity ? oldText : oldText.replace(/[0-9]/, digit => String((Number(digit) + 1) % 10));
        const args = edit.parse({ destination: 'bot', format: fixture.format, action: 'replace', inputName: sourceName,
          outputName, replacements: { [oldText]: newText } });
        const binding = await edit.bind!(args, signal, 'scout', { uploads: [] });
        const result = await edit.run(args, signal, binding.fingerprint, options) as { result: { replacements: number; fidelity: { changed_parts: string[] } } };
        expect(result.result.replacements).toBeGreaterThan(0);
        const output = workspace.readInScope(scope, outputName);
        expect(workspace.readInScope(scope, sourceName).equals(original)).toBe(true);
        if (identity) {
          expect(output.equals(original), `fixture ${index} identity copy`).toBe(true);
          expect(result.result.fidelity.changed_parts).toEqual([]);
          continue;
        }
        const before = await JSZip.loadAsync(original);
        const after = await JSZip.loadAsync(output);
        expect(Object.keys(after.files)).toEqual(Object.keys(before.files));
        const changed: string[] = [];
        for (const name of Object.keys(before.files)) {
          const a = await before.files[name]!.async('nodebuffer');
          const b = await after.files[name]!.async('nodebuffer');
          if (a.equals(b)) continue;
          changed.push(name);
          expect(name.endsWith('.xml'), `fixture ${index} binary asset unchanged: ${name}`).toBe(true);
          expect(withoutText(a.toString('utf8')), `fixture ${index} formatting unchanged: ${name}`).toBe(withoutText(b.toString('utf8')));
        }
        expect(changed.length).toBeGreaterThan(0);
        expect(changed.sort()).toEqual(result.result.fidelity.changed_parts);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});
