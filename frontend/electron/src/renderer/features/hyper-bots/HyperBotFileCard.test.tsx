import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { HyperBotFileNameText } from './HyperBotFileCard';

it('isolates a Hebrew base name so the extension stays at the end', () => {
  expect(renderToStaticMarkup(<HyperBotFileNameText name="סיכום-ישיבה (2).docx" />))
    .toBe('<bdi dir="ltr" title="סיכום-ישיבה (2).docx"><bdi dir="auto">סיכום-ישיבה (2)</bdi>.docx</bdi>');
});

it('keeps names without an extension, and dot files, as one isolated run', () => {
  expect(renderToStaticMarkup(<HyperBotFileNameText name="README" />)).toBe('<bdi dir="auto" title="README">README</bdi>');
  expect(renderToStaticMarkup(<HyperBotFileNameText name=".env" />)).toBe('<bdi dir="auto" title=".env">.env</bdi>');
});
