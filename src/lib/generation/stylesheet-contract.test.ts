import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderPage } from './kit/page';
import { renderStylesheet } from './kit/stylesheet';
import { normaliseTokens } from './kit/tokens';
import { TEMPLATES, templateById } from './kit/templates';
import { pagesWithoutStylesheet, STYLESHEET_LINK } from './stylesheet-repair';
import type { Section } from './kit/sections';

/**
 * Every place a page can lose its design.
 *
 * A site came back as Times New Roman with blue underlined links — the words
 * all present, in order, and not one rule applied. That is what a browser
 * does when the single file carrying the whole stylesheet is missing, or when
 * the page stops pointing at it. There are four ways in: the build, an edit
 * that re-emits a page, a look switch that re-renders the sheet, and the two
 * routes that serve the files. All four are closed here.
 */

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const pipeline = read('src/lib/generation/pipeline.ts');
const previewRoute = read('src/app/preview/[projectId]/[...path]/route.ts');
const publishedRoute = read('src/app/s/[slug]/[[...path]]/route.ts');
const designRoute = read('src/app/api/projects/[id]/design/route.ts');

const tokens = normaliseTokens({ palette: { accent: '#b2402f' } });

describe('what the kit emits', () => {
  const sections: Section[] = [{ id: 'hero', kind: 'hero', layout: 'centre', heading: 'Atelier' }];
  const site = {
    businessName: 'Atelier',
    tagline: 'Digital growth.',
    pages: [{ path: 'index.html', title: 'Home' }],
    contact: { email: 'hi@atelier.in' },
    tokens,
  };

  it('links the stylesheet from every page it renders', () => {
    const html = renderPage(site, { path: 'index.html', title: 'Home', description: 'x', sections });
    expect(html).toContain(STYLESHEET_LINK);
    expect(pagesWithoutStylesheet([{ path: 'index.html', content: html }])).toEqual([]);
  });

  /**
   * The tag the kit writes and the pattern the repair looks for have to be the
   * same pattern, or the repair rewrites a head that was already correct.
   */
  it('writes the tag the repair recognises', () => {
    expect(pagesWithoutStylesheet([{ path: 'x.html', content: `<head>${STYLESHEET_LINK}</head>` }])).toEqual([]);
  });
});

describe('the stylesheet itself', () => {
  /**
   * One unclosed brace or comment swallows every rule after it, and an
   * unclosed comment at the top swallows the file — which looks exactly like
   * no stylesheet at all.
   */
  it.each(TEMPLATES.map((template) => [template.id]))('%s closes every brace and comment', (id) => {
    for (const dimensional of [false, true]) {
      const css = renderStylesheet(tokens, templateById(id), dimensional);
      expect((css.match(/\{/g) ?? []).length, `${id} braces`).toBe((css.match(/\}/g) ?? []).length);
      expect((css.match(/\/\*/g) ?? []).length, `${id} comments`).toBe((css.match(/\*\//g) ?? []).length);
      expect(css.length).toBeGreaterThan(1_000);
    }
  });
});

describe('the four ways in', () => {
  it('a build repairs itself rather than saving a site with no design', () => {
    expect(pipeline).toContain('const dressed = repairStylesheet(complete');
    expect(pipeline).toContain('files: dressed');
  });

  it('an edit cannot undress the site', () => {
    const edit = pipeline.slice(pipeline.indexOf('export async function runChatEdit'));
    expect(edit).toContain('pagesWithoutStylesheet(merged)');
    expect(edit.indexOf('repairStylesheet(merged')).toBeLessThan(
      edit.indexOf('const version = await createVersion'),
    );
  });

  /**
   * The look switch rendered a stylesheet from the tokens alone, which takes
   * the template and the 3D flag from their defaults — so changing the look
   * swapped the site's own design template for the default one and dropped
   * every dimensional rule. It kept the words and lost the design, which is
   * the one thing that route promises cannot happen.
   */
  it('a look switch keeps the template the site was built with', () => {
    expect(designRoute).toContain('await builtWith(id)');
    expect(designRoute).toContain('renderStylesheet(variant.tokens, template, dimensional)');
    expect(designRoute).not.toMatch(/renderStylesheet\(variant\.tokens\)/);
  });

  it.each([
    ['the preview', previewRoute],
    ['the published site', publishedRoute],
  ])('%s repairs a site that lost it, rather than serving it bare', (_name, source) => {
    expect(source).toContain('missingStylesheet(stored)');
    expect(source).toContain('repairStylesheet(stored');
    // From the project's own tokens, so a repair keeps its colours.
    expect(source).toContain('normaliseTokens(project.design_system)');
  });

  /** A query on every request to a healthy site would be a real cost. */
  it.each([
    ['the preview', previewRoute],
    ['the published site', publishedRoute],
  ])('%s looks the template up only when something is wrong', (_name, source) => {
    expect(source).toContain('broken ? await builtWith');
  });
});
