import type { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getCurrentFiles, getVersionFiles } from '@/lib/generation/storage';
import {
  missingStylesheet,
  pagesWithoutStylesheet,
  repairStylesheet,
} from '@/lib/generation/stylesheet-repair';
import { renderStylesheet } from '@/lib/generation/kit/stylesheet';
import { normaliseTokens } from '@/lib/generation/kit/tokens';
import { builtWith } from '@/lib/generation/built-with';
import { normalizePath } from '@/lib/generation/parser';
import { EDITOR_BRIDGE } from '@/lib/generation/editor-bridge';
import { isSupabaseConfigured } from '@/lib/env';
import { selfOrigin } from '@/lib/self-origin';
import { pendingPage } from '@/lib/generation/kit/placeholder';
import { decorate, loadSiteExtras } from '@/lib/site-extras';
import { loadShop } from '@/lib/shop/load';
import { shopPaymentKeys } from '@/lib/shop/gateway';
import {
  decorateWithShop,
  improvisedPage,
  productResponse,
  productSlugFromPath,
  shopSlotFor,
  type ShopRequest,
} from '@/lib/shop/serve';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml',
  webmanifest: 'application/manifest+json',
};

/**
 * Serves generated site files for the in-app preview.
 *
 * Generated code is treated as untrusted output (spec Section 16). It is always
 * rendered inside an iframe with `sandbox="allow-scripts"` and no
 * `allow-same-origin`, so it executes in an opaque origin with no access to
 * Lumen's cookies or DOM. The CSP below is a second, independent barrier:
 * no network egress except images, no framing by other origins.
 */
function previewCsp(origin: string): string {
  // The origin is named literally rather than written as 'self'.
  //
  // Because the iframe has no allow-same-origin, the document inside it runs
  // in an opaque origin, and 'self' resolves to *that* — matching nothing, not
  // even the deployment that served the page. Sites used to be one HTML file
  // with its CSS inline, so nothing noticed. They are a real stylesheet and a
  // real script now, and both were being blocked: the preview rendered as bare
  // black-on-white text and links while the same page opened in a tab looked
  // finished.
  return [
    "default-src 'none'",
    // The gateway's own hosts, so an owner can test their real checkout before
    // publishing it. A preview is only ever the owner looking at their own
    // site, so this is narrower in practice than it looks.
    `script-src 'unsafe-inline' ${origin} https://checkout.razorpay.com`,
    `style-src 'unsafe-inline' ${origin} https://fonts.googleapis.com`,
    'font-src https://fonts.gstatic.com data:',
    `img-src ${origin} https: data:`,
    // An uploaded video is served from Supabase storage, not from here. Without
    // this, default-src 'none' blocks it and the <video> renders as a black box.
    'media-src https: data: blob:',
    // The site assistant talks back to Lumen. Without this the widget appears
    // and then fails silently on the first message.
    `connect-src ${origin} https://api.razorpay.com https://lumberjack.razorpay.com`,
    'frame-src https://www.youtube-nocookie.com https://player.vimeo.com https://api.razorpay.com https://checkout.razorpay.com',
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
  ].join('; ');
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ projectId: string; path: string[] }> },
) {
  if (!isSupabaseConfigured) return new Response('Not found', { status: 404 });

  const { projectId, path } = await context.params;
  const requested = normalizePath(path.join('/')) ?? 'index.html';

  const admin = createAdminClient();
  const { data: project } = await admin
    .from('projects')
    .select('id, user_id, is_template, design_system')
    .eq('id', projectId)
    .maybeSingle();

  if (!project) return new Response('Not found', { status: 404 });

  if (!project.is_template) {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user || user.id !== project.user_id) return new Response('Not found', { status: 404 });
  }

  const versionId = request.nextUrl.searchParams.get('version');
  const stored = versionId ? await getVersionFiles(versionId) : await getCurrentFiles(projectId);

  /**
   * A stylesheet, guaranteed.
   *
   * A site that has lost styles.css — or a page that has lost the link to it
   * — renders as Times New Roman and blue underlined links: every word
   * present, the whole design gone. It reads as the generator having produced
   * something terrible, and it is one missing file. Rebuilt here from the
   * project's own tokens and template, so the repair keeps the site's colours
   * rather than handing it a generic sheet.
   */
  const broken = missingStylesheet(stored) || pagesWithoutStylesheet(stored).length > 0;
  // The template is only looked up when something is actually wrong: it is a
  // query, and an ordinary preview must not pay for it.
  const design = broken ? await builtWith(projectId) : null;
  const files = design
    ? repairStylesheet(stored, () =>
        renderStylesheet(normaliseTokens(project.design_system), design.template, design.dimensional),
      )
    : stored;

  // The owner looking at their own shop. Same renderer as the published site,
  // but the frame here is sandboxed into an opaque origin and sends no cookies
  // with its subresource requests — so it could never load a stylesheet of its
  // own, and everything is inlined instead. Its policy allows that; the
  // published site's policy is the other way round.
  const shop = await loadShop(projectId).catch(() => null);
  // So the owner testing their own checkout is told the same thing a customer
  // will be, rather than finding out after publishing.
  const takesPayments = shop?.enabled ? Boolean(await shopPaymentKeys(projectId)) : false;
  const shopRequest: ShopRequest | null = shop?.enabled
    ? {
        shop,
        base: `/preview/${projectId}/`,
        endpoint: `/api/shop/preview/${projectId}/orders`,
        storageKey: `preview-${projectId}`,
        inline: true,
        takesPayments,
      }
    : null;
  const category = request.nextUrl.searchParams.get('category');

  const file =
    files.find((candidate) => candidate.path === requested) ??
    (requested.endsWith('/') || !requested.includes('.')
      ? files.find((candidate) => candidate.path === `${requested.replace(/\/$/, '')}.html`)
      : undefined);

  const origin = selfOrigin(request.headers, request.nextUrl.origin);

  // A shop page with no file behind it: a product, or a shop switched on for a
  // site built before there was one.
  const home = files.find((candidate) => candidate.path === 'index.html')?.content ?? null;
  // Only when no real file answers this path, for the same reason as above.
  if (shopRequest && home && !file) {
    const shopPage = (() => {
      const productSlug = productSlugFromPath(requested);
      if (productSlug) return productResponse(productSlug, home, shopRequest);
      const slot = shopSlotFor(requested);
      return slot ? improvisedPage(slot, home, shopRequest, category) : null;
    })();

    if (shopPage) {
      return new Response(
        decorate(inlineAssets(shopPage, files), await loadSiteExtras(projectId, { chatbot: false })),
        {
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'content-security-policy': previewCsp(origin),
            'x-content-type-options': 'nosniff',
            'cache-control': 'no-store',
          },
        },
      );
    }
  }

  if (!file) {
    // A page the nav links to but the build has not assembled yet. The owner is
    // watching their own site fill in, so say that, in the site's own styling.
    const wantsPage = !requested.includes('.') || requested.endsWith('.html');
    if (!wantsPage) return new Response('Not found', { status: 404 });

    const sheet = files.find((candidate) => candidate.path === 'styles.css');
    const hasHome = files.some((candidate) => candidate.path === 'index.html');

    return new Response(
      pendingPage({
        title: 'Still being written',
        label: 'Coming up',
        heading: 'This page is still being written',
        message:
          'The rest of the site is being assembled right now. Give it a moment and this page will be here.',
        homeHref: hasHome ? 'index.html' : undefined,
        css: sheet && !/<\/\s*style/i.test(sheet.content) ? sheet.content : null,
      }),
      {
        status: 404,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': previewCsp(origin),
          'cache-control': 'no-store',
        },
      },
    );
  }

  const extension = file.path.split('.').pop() ?? 'txt';

  // Visual-edit mode injects the postMessage bridge. The iframe stays sandboxed
  // without allow-same-origin, so this is the only channel between the two.
  const editorMode = request.nextUrl.searchParams.get('editor') === '1';

  // The assistant rides along on the preview too, so "live on the site" can be
  // seen rather than taken on trust. Not in visual-edit mode: a floating bubble
  // over the page being edited is something to click by accident.
  const html =
    extension === 'html'
      ? decorateWithShop(
          decorate(
          inlineAssets(file.content, files),
          // Not in visual-edit mode: a floating bubble over the page being
          // edited is something to click by accident.
            await loadSiteExtras(projectId, { chatbot: !editorMode }),
          ),
          shopRequest,
          category,
        )
      : file.content;
  const body =
    editorMode && extension === 'html'
      ? html.includes('</body>')
        ? html.replace('</body>', `${EDITOR_BRIDGE}</body>`)
        : html + EDITOR_BRIDGE
      : html;

  return new Response(body, {
    headers: {
      'content-type': CONTENT_TYPES[extension] ?? 'text/plain; charset=utf-8',
      'content-security-policy': previewCsp(origin),
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-store',
    },
  });
}

/**
 * Folds the site's stylesheet and script into the page before serving it.
 *
 * The preview iframe is sandboxed without allow-same-origin, which has two
 * consequences for anything the page loads for itself. Its origin is opaque, so
 * a CSP written with 'self' matches nothing; and its requests are not same-site,
 * so the session cookie this route authenticates with is not sent with them.
 * A separate styles.css therefore could not load under any policy, and the
 * preview rendered as unstyled text while the same page opened in a tab looked
 * finished. Inlining removes the subresource rather than trying to authorise it.
 *
 * Published sites at /s/<slug> are ordinary top-level pages and keep their real
 * stylesheet and script files.
 */
function inlineAssets(html: string, files: { path: string; content: string }[]): string {
  const asset = (path: string, closer: string) => {
    const content = files.find((file) => file.path === path)?.content;
    // A file that could close its own tag would break out of it. Ours never
    // does; anything that does keeps its <link> and simply does not apply.
    if (!content || new RegExp(`</\\s*${closer}`, 'i').test(content)) return null;
    return content;
  };

  let out = html;

  const css = asset('styles.css', 'style');
  if (css) {
    out = out.replace(
      /<link\b[^>]*href=["']\.?\/?styles\.css["'][^>]*>/i,
      `<style>\n${css}\n</style>`,
    );
  }

  const js = asset('script.js', 'script');
  if (js) {
    out = out.replace(
      /<script\b[^>]*src=["']\.?\/?script\.js["'][^>]*>\s*<\/script>/i,
      `<script>\n${js}\n</script>`,
    );
  }

  return out;
}
