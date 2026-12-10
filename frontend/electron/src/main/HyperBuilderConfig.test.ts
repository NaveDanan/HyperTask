// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import path from 'node:path';
import { getConfig } from 'app-builder-lib/internal';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');

describe('electron-builder configs', () => {
  it.each([
    ['electron-builder.yml', 'debug'],
    ['electron-builder.windows-release.yml', 'release'],
  ])('%s packages each extra resource once, including the Artifact Runtime and core', async (file, profile) => {
    const { fileOptions } = await getConfig(root, file, null);
    const resources = fileOptions?.extraResources;
    const entries = Array.isArray(resources) ? resources : [resources];
    const sources = entries.map(entry => typeof entry === 'string' ? entry : entry?.from);
    expect(sources.filter(source => source === 'resources/artifact-runtime')).toHaveLength(1);
    expect(sources.filter(source => source === '../../LICENSE')).toHaveLength(1);
    expect(sources).toContain(`../rust-lib/target/x86_64-pc-windows-msvc/${profile}/hypertask_core.exe`);
    expect(sources.length).toBe(new Set(sources).size);
  });

  it('configures the Windows installer and portable ZIP without an inferred update feed', async () => {
    const config = await getConfig(root, 'electron-builder.windows-release.yml', null);
    expect(config.win?.target).toEqual(['nsis', 'zip']);
    expect(config.publish).toBeNull();
  });
});
