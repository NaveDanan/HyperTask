// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');

/** The `from` of every `fileOptions.extraResources` entry in an electron-builder YAML config. */
function extraResourceSources(file: string): string[] {
  const lines = fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/);
  const start = lines.findIndex(line => line === '  extraResources:');
  if (start < 0) return [];
  const sources: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line && !/^ {4}/.test(line)) break;
    const from = /^ {4}- from: (.+)$/.exec(line)?.[1];
    if (from) sources.push(from.trim());
  }
  return sources;
}

/** electron-builder concatenates `extraResources` of a config with the one it extends (deepAssign merges arrays). */
const merged = (file: string) => {
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  const parent = /^extends: \.\/(.+)$/m.exec(text)?.[1];
  return [...(parent ? extraResourceSources(parent) : []), ...extraResourceSources(file)];
};

describe('electron-builder configs', () => {
  it.each(['electron-builder.yml', 'electron-builder.windows-release.yml'])('%s packages each extra resource once, including the Artifact Runtime', file => {
    const sources = merged(file);
    expect(sources.filter(source => source === 'resources/artifact-runtime')).toHaveLength(1);
    expect(sources.filter(source => source === '../../LICENSE')).toHaveLength(1);
    expect(sources.length).toBe(new Set(sources).size);
  });
});
