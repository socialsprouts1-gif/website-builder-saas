import type { SiteFile } from './types';

/**
 * A page served without its stylesheet, and what to do about it.
 *
 * A generated site is three files and some pages: styles.css carries every
 * rule, and without it a browser falls back to its own defaults — Times New
 * Roman, blue underlined links, no layout, no colour. The words are all still
 * there, in order, which is why it reads as the generator having produced
 * something terrible rather than as one missing file.
 *
 * It should not be possible, and it is checked at the end of a build. This is
 * the other half: whatever the cause, a site that has lost its stylesheet is
 * repaired on the way out rather than served looking like that.
 */

/** Whether this set of files can actually be rendered as a styled site. */
export function missingStylesheet(files: SiteFile[]): boolean {
  const sheet = files.find((file) => file.path === 'styles.css');
  return !sheet || sheet.content.trim().length === 0;
}

/**
 * Which pages do not load the stylesheet they are shipped with.
 *
 * The other way to lose it: the file is there and nothing points at it,
 * usually because an edit re-emitted a page and dropped the link out of the
 * head. Same blank-looking result, different cause, so both are named.
 */
export function pagesWithoutStylesheet(files: SiteFile[]): string[] {
  return files
    .filter((file) => file.path.endsWith('.html'))
    .filter((file) => !/<link\b[^>]*href=["'][^"']*styles\.css["']/i.test(file.content))
    .map((file) => file.path);
}

/** The tag a page needs in its head, as the kit writes it. */
export const STYLESHEET_LINK = '<link rel="stylesheet" href="styles.css" />';

/**
 * Puts a stylesheet back, and points every page at it.
 *
 * `rebuild` renders one from the project's own tokens, so a repaired site
 * keeps its colours and its type rather than being handed a generic sheet.
 * Pages that already link it are untouched.
 */
export function repairStylesheet(files: SiteFile[], rebuild: () => string): SiteFile[] {
  const needsSheet = missingStylesheet(files);
  const orphans = new Set(pagesWithoutStylesheet(files));
  if (!needsSheet && orphans.size === 0) return files;

  const withSheet = needsSheet
    ? [
        { path: 'styles.css', content: rebuild() },
        ...files.filter((file) => file.path !== 'styles.css'),
      ]
    : files;

  if (orphans.size === 0) return withSheet;

  return withSheet.map((file) => {
    if (!orphans.has(file.path)) return file;
    // Into the head where the kit puts it. A page with no head at all is not
    // one of ours and is left exactly as it is.
    if (!/<head[^>]*>/i.test(file.content)) return file;
    return {
      ...file,
      content: file.content.replace(/<head([^>]*)>/i, (match) => `${match}\n    ${STYLESHEET_LINK}`),
    };
  });
}
