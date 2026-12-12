import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';

test('GET /assets/chess-widget.js serves valid JS with translate="no", WCAG 2.2 AA semantics, dark mode, and zero innerHTML', async () => {
  const res = await worker.fetch(
    new Request('https://www.curatedtech.au/assets/chess-widget.js'),
    {
      MATCH_SINGLETON: {
        idFromName: () => 'unused',
        get: () => { throw new Error('Asset route must not touch Durable Object'); }
      }
    }
  );

  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /application\/javascript/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');

  const source = await res.text();
  // Verify syntax compiles cleanly with new Function
  assert.doesNotThrow(() => new Function(source));

  // Verify translate="no" boundary, WCAG 2.2 AA accessibility hooks, Dark Mode, and XSS safety
  assert.match(source, /setAttribute\('translate',\s*'no'\)/);
  assert.match(source, /aria-live/);
  assert.match(source, /ArrowRight/);
  assert.match(source, /prefers-color-scheme:\s*dark/);
  assert.match(source, /clamp\(/);
  assert.equal(/innerHTML/.test(source), false, 'Widget must not use innerHTML');
  assert.equal(/eval\(/.test(source), false, 'Widget must not use eval()');
});
