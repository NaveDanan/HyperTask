import { expect, it } from 'vitest';
import { HYPER_THEATRE_DEFAULT_WORLD, HYPER_THEATRE_FIELD_TYPES, HYPER_THEATRE_PLACEHOLDER, HYPER_THEATRE_WORLDS } from './HyperTheatreContract';
import { HYPER_THEATRE_WORLD } from './HyperTheatreWorlds';
import { hyperParseAppCode } from '../HyperAppCode';

it('lists the eight worlds with paper as the default', () => {
  expect(HYPER_THEATRE_WORLDS).toEqual(['paper', 'midnight', 'garden', 'arcade', 'sunroom', 'ink', 'blueprint', 'aurora']);
  expect(HYPER_THEATRE_DEFAULT_WORLD).toBe('paper');
  expect(Object.keys(HYPER_THEATRE_WORLD).sort()).toEqual([...HYPER_THEATRE_WORLDS].sort());
  expect(HYPER_THEATRE_FIELD_TYPES).toEqual(['text', 'number', 'date', 'boolean', 'list']);
});

it('ships a placeholder that is a valid version 3 entry point', () => {
  expect(HYPER_THEATRE_PLACEHOLDER).toBe("import { Opening } from 'hyper';\nexport default function App() { return <Opening />; }\n");
  const app = hyperParseAppCode(JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Opening', subtitle: '', files: { 'App.tsx': HYPER_THEATRE_PLACEHOLDER } }));
  expect(app.files['App.tsx']).toBe(HYPER_THEATRE_PLACEHOLDER);
});
