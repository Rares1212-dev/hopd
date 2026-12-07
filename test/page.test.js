import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// A bad regex or a typo in the phone page only shows up when the script runs, and then the
// page hangs on "connecting…". Run its top level against a stand-in DOM to catch that here.
test('the phone page script runs', () => {
  const html = fs.readFileSync(new URL('../src/phone.html', import.meta.url), 'utf8');
  const script = html.split('<script>')[1].split('</script>')[0];
  const node = () => new Proxy(function () {}, {
    get: (_, key) => {
      if (key === 'classList') return { add() {}, remove() {}, contains: () => false };
      if (key === 'style') return {};
      if (key === 'value' || key === 'textContent') return '';
      return node();
    },
    apply: () => node(),
    set: () => true,
  });
  const globals = {
    document: { getElementById: node, createElement: node, createTextNode: node, addEventListener() {}, visibilityState: 'visible', hasFocus: () => true },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { pathname: '/' },
    fetch: () => new Promise(() => {}),
    addEventListener() {}, setInterval() {}, setTimeout() {}, clearInterval() {}, clearTimeout() {},
    getComputedStyle: () => ({}), alert() {}, confirm: () => true,
  };
  assert.doesNotThrow(() => new Function(...Object.keys(globals), script)(...Object.values(globals)));
  assert.ok(script.includes('function ansiToNodes'), 'the terminal colour parser is there');
});

test('the page and its vendored code hold no stray control characters', () => {
  for (const file of ['../src/phone.html', '../src/vendor/orbs.js']) {
    const text = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
    const stray = [...text].filter(c => c.charCodeAt(0) < 32 && !'\t\n\r'.includes(c));
    assert.equal(stray.length, 0, file);
  }
});
