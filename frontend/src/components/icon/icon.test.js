import { describe, expect, it } from 'vitest';
import { hasIcon, icon } from './icon.js';

// Every source file, as text, so we can find the icon names the code asks for.
const sources = import.meta.glob('/src/**/*.js', {
  query: '?raw',
  import: 'default',
  eager: true,
});

describe('icon registry', () => {
  it('renders registered icons as decorative SVGs, or labelled when asked', () => {
    const decorative = icon('check');
    expect(decorative.tagName.toLowerCase()).toBe('svg');
    expect(decorative.getAttribute('aria-hidden')).toBe('true');

    const labelled = icon('check', { label: 'Done' });
    expect(labelled.getAttribute('role')).toBe('img');
    expect(labelled.getAttribute('aria-label')).toBe('Done');
  });

  it('refuses unknown names loudly', () => {
    expect(() => icon(/** @type {any} */ ('no-such-icon'))).toThrow(/Unknown icon/);
  });

  // An unregistered name only blows up when that screen is used (it did once:
  // the invitation dialog), so check every name the codebase refers to.
  it('has an entry for every icon name used anywhere in the source', () => {
    const patterns = [
      /\bicon(?:End)?:\s*'([a-z0-9-]+)'/g, // icon: 'copy'  /  iconEnd: 'chevron-down'
      /\bicon\(\s*'([a-z0-9-]+)'/g, // icon('check', ...)
    ];
    const used = new Map();
    for (const [file, text] of Object.entries(sources)) {
      if (file.endsWith('.test.js')) continue;
      for (const pattern of patterns) {
        for (const match of String(text).matchAll(pattern)) {
          used.set(match[1], file);
        }
      }
    }

    expect(used.size).toBeGreaterThan(20); // the scan really found the usages
    const missing = [...used]
      .filter(([name]) => !hasIcon(name))
      .map(([name, file]) => `${name} (${file})`);
    expect(missing).toEqual([]);
  });
});
