/**
 * Credit-line accessibility helpers (gev/src/data/dataCredits.js): Cesium's
 * ion logo credit link ships without an accessible name; labelCreditLinks fills
 * it in idempotently and observeCreditAccessibility keeps it labelled across
 * Cesium's credit re-renders.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { labelCreditLinks, observeCreditAccessibility } from './dataCredits.js';

function fakeAnchor(href, imgTitle) {
  const attrs = { href };
  const imgAttrs = imgTitle === undefined ? {} : { title: imgTitle };
  const img = {
    getAttribute: (k) => (k in imgAttrs ? imgAttrs[k] : null),
    hasAttribute: (k) => k in imgAttrs,
    setAttribute: (k, v) => {
      imgAttrs[k] = v;
    },
  };
  return {
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => {
      attrs[k] = v;
    },
    hasAttribute: (k) => k in attrs,
    querySelector: (sel) => (sel === 'img' ? img : null),
    attrs,
    img: imgAttrs,
  };
}

const container = (anchors) => ({
  querySelectorAll: (sel) => (sel === 'a[href]' ? anchors : []),
});

test('labels the Cesium ion logo link from the image title and blanks the decorative alt', () => {
  const logo = fakeAnchor('https://cesium.com/', 'Cesium ion');
  // powered-by text credit is an <a> without an <img> child
  const textCredit = { getAttribute: (k) => (k === 'href' ? 'https://www.esri.com' : null), querySelector: () => null };
  const labelled = labelCreditLinks(container([logo, textCredit]));
  assert.equal(labelled, 1);
  assert.equal(logo.attrs['aria-label'], 'Cesium ion');
  assert.equal(logo.img.alt, '');
  assert.equal(textCredit.attrs, undefined);
});

test('is idempotent and keeps an existing aria-label', () => {
  const logo = fakeAnchor('https://cesium.com/', 'Cesium ion');
  logo.setAttribute('aria-label', 'Cesium ion credit');
  assert.equal(labelCreditLinks(container([logo])), 0);
  assert.equal(logo.attrs['aria-label'], 'Cesium ion credit');
  assert.equal(logo.img.alt, '');
});

test('falls back to a default name when the image has no title', () => {
  const logo = fakeAnchor('https://cesium.com/', undefined);
  assert.equal(labelCreditLinks(container([logo])), 1);
  assert.equal(logo.attrs['aria-label'], 'Cesium ion');
});

test('ignores non-Cesium links and tolerates null/missing DOM', () => {
  const other = fakeAnchor('https://example.org/', 'Example');
  assert.equal(labelCreditLinks(container([other])), 0);
  assert.equal(other.attrs['aria-label'], undefined);
  assert.equal(labelCreditLinks(null), 0);
  assert.equal(labelCreditLinks({}), 0);
});

test('observeCreditAccessibility labels now and returns a disconnect function', () => {
  const logo = fakeAnchor('https://cesium.com/', 'Cesium ion');
  let observed = null;
  let disconnected = false;
  const Original = globalThis.MutationObserver;
  globalThis.MutationObserver = class {
    constructor(cb) {
      this.cb = cb;
    }
    observe(target, options) {
      observed = { target, options };
    }
    disconnect() {
      disconnected = true;
    }
  };
  try {
    const disconnect = observeCreditAccessibility(container([logo]));
    assert.equal(logo.attrs['aria-label'], 'Cesium ion');
    assert.ok(observed);
    assert.equal(observed.options.subtree, true);
    assert.equal(typeof disconnect, 'function');
    disconnect();
    assert.equal(disconnected, true);
    assert.equal(typeof observeCreditAccessibility(null), 'function');
  } finally {
    globalThis.MutationObserver = Original;
  }
});
