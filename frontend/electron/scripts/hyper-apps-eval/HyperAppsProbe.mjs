import { setTimeout as wait } from 'node:timers/promises';

// The expanded sidebar renders the label as text. The collapsed rail uses aria-label.
export const appsButton = `[...document.querySelectorAll('button')].find(b =>
  !b.closest('.hyper-apps') && b.getClientRects().length &&
  ['Apps', 'אפליקציות'].includes(b.getAttribute('aria-label') || b.textContent.trim()))`;

function findFrame(tree, url) {
  if (tree.frame.url === url) return tree.frame;
  for (const child of tree.childFrames ?? []) {
    const match = findFrame(child, url);
    if (match) return match;
  }
}

// Only inspect the saved app's visible sandbox. Never pick another app or its draft.
export async function probeSavedApp({ host, name, listTargets, connect, timeout = 15000, interval = 250 }) {
  const activeUrl = `[...document.querySelectorAll(
    '.ha-studio:not(:has(.ha-chat)) .ha-preview[aria-busy="false"] .ha-code-app iframe[src^="hyper-app://sandbox/"]'
  )].find(f => f.title === ${JSON.stringify(name)} && f.getClientRects().length)?.src`;
  const deadline = Date.now() + timeout;
  let reason = 'Saved app iframe not visible';
  do {
    const url = await host.evaluate(activeUrl);
    if (url) {
      let child;
      try {
        let frame = findFrame((await host.send('Page.getFrameTree')).frameTree, url);
        if (!frame) {
          // Chromium may expose the sandbox as a separate target only after it navigates.
          const target = (await listTargets()).find(t => t.type === 'iframe' && t.url === url);
          if (target) {
            child = await connect(target);
            frame = findFrame((await child.send('Page.getFrameTree')).frameTree, url);
          }
        }
        if (frame) {
          const page = child ?? host;
          const world = await page.send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'hyper-eval' });
          if (!world.executionContextId) throw Error('No isolated evaluation context');
          let previous;
          do {
            const probe = await page.evaluate(`document.readyState === 'complete' && document.body &&
              [...document.images].every(e => e.complete) && ({
                text:document.body.innerText, dir:document.documentElement.dir, lang:document.documentElement.lang,
                overflow:document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
                images:[...document.images].map(e => ({ loaded:e.naturalWidth > 0, src:e.currentSrc?.slice(0,80) }))
              })`, world.executionContextId);
            if (probe && JSON.stringify(probe) === previous) {
              if (await host.evaluate(activeUrl) === url) return probe;
              break;
            }
            previous = JSON.stringify(probe);
            await wait(interval);
          } while (Date.now() < deadline);
          reason = 'Saved app iframe changed or did not finish loading';
        } else reason = 'No matching sandbox in frame tree or iframe targets';
      } catch (error) {
        // A sandbox can disappear while saving remounts the preview.
        reason = error.message;
      } finally {
        child?.close();
      }
    }
    await wait(interval);
  } while (Date.now() < deadline);
  throw Error(reason);
}
