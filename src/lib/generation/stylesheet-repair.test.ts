import { describe, expect, it } from 'vitest';
import {
  STYLESHEET_LINK,
  missingStylesheet,
  pagesWithoutStylesheet,
  repairStylesheet,
} from './stylesheet-repair';
import type { SiteFile } from './types';

/**
 * A site came back looking like a 1996 text document: Times New Roman, blue
 * underlined links, every section stacked in document order. Nothing was
 * wrong with the words — the page simply had no CSS, which is what a browser
 * does when the one file carrying every rule is missing or unlinked.
 *
 * It reads as the generator having produced something terrible. It is one
 * missing file, and it is repairable on the way out.
 */

const page = (head = STYLESHEET_LINK) =>
  `<!doctype html><html><head>${head}<title>x</title></head><body><h1>Atelier</h1></body></html>`;

const SHEET = 'body { color: #111 }';
const rebuild = () => SHEET;

describe('spotting it', () => {
  it('sees a file set with no stylesheet at all', () => {
    expect(missingStylesheet([{ path: 'index.html', content: page() }])).toBe(true);
  });

  /** An empty file is the same outage with a 200 in front of it. */
  it('sees an empty stylesheet as no stylesheet', () => {
    expect(missingStylesheet([{ path: 'styles.css', content: '   \n' }])).toBe(true);
  });

  it('is happy with a real one', () => {
    expect(missingStylesheet([{ path: 'styles.css', content: SHEET }])).toBe(false);
  });

  /** The other way to lose it: the file is there, the page forgot the link. */
  it('names the pages that do not load it', () => {
    const files: SiteFile[] = [
      { path: 'styles.css', content: SHEET },
      { path: 'index.html', content: page() },
      { path: 'about.html', content: page('') },
    ];
    expect(pagesWithoutStylesheet(files)).toEqual(['about.html']);
  });

  it('accepts the link however it is written', () => {
    for (const head of [
      '<link rel="stylesheet" href="styles.css" />',
      "<link href='./styles.css' rel='stylesheet'>",
      '<link rel="stylesheet" href="/s/atelier/styles.css">',
    ]) {
      expect(pagesWithoutStylesheet([{ path: 'index.html', content: page(head) }]), head).toEqual([]);
    }
  });
});

describe('putting it back', () => {
  it('rebuilds the stylesheet from the site’s own tokens', () => {
    const repaired = repairStylesheet([{ path: 'index.html', content: page() }], rebuild);
    expect(repaired.find((file) => file.path === 'styles.css')?.content).toBe(SHEET);
  });

  it('links it from a page that had lost the link', () => {
    const repaired = repairStylesheet(
      [
        { path: 'styles.css', content: SHEET },
        { path: 'index.html', content: page('') },
      ],
      rebuild,
    );
    const html = repaired.find((file) => file.path === 'index.html')!.content;
    expect(html).toContain(STYLESHEET_LINK);
    expect(pagesWithoutStylesheet(repaired)).toEqual([]);
  });

  it('fixes both at once', () => {
    const repaired = repairStylesheet([{ path: 'index.html', content: page('') }], rebuild);
    expect(missingStylesheet(repaired)).toBe(false);
    expect(pagesWithoutStylesheet(repaired)).toEqual([]);
  });

  /** A healthy site must come back as the very same objects, not a rebuild. */
  it('changes nothing when there is nothing wrong', () => {
    const files: SiteFile[] = [
      { path: 'styles.css', content: SHEET },
      { path: 'index.html', content: page() },
    ];
    expect(repairStylesheet(files, rebuild)).toBe(files);
  });

  it('leaves every other file alone', () => {
    const files: SiteFile[] = [
      { path: 'index.html', content: page('') },
      { path: 'script.js', content: 'console.log(1)' },
      { path: 'sitemap.xml', content: '<urlset/>' },
    ];
    const repaired = repairStylesheet(files, rebuild);
    expect(repaired.find((file) => file.path === 'script.js')?.content).toBe('console.log(1)');
    expect(repaired.find((file) => file.path === 'sitemap.xml')?.content).toBe('<urlset/>');
  });

  /** Markup that is not one of ours is not ours to rewrite. */
  it('does not invent a head for a page that has none', () => {
    const odd = '<h1>no head here</h1>';
    const repaired = repairStylesheet([{ path: 'index.html', content: odd }], rebuild);
    expect(repaired.find((file) => file.path === 'index.html')?.content).toBe(odd);
  });

  it('only renders a stylesheet when one is actually needed', () => {
    let calls = 0;
    repairStylesheet(
      [
        { path: 'styles.css', content: SHEET },
        { path: 'index.html', content: page() },
      ],
      () => {
        calls += 1;
        return SHEET;
      },
    );
    expect(calls).toBe(0);
  });
});
