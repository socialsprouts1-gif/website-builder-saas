import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getCurrentFiles, createVersion } from '@/lib/generation/storage';
import { renderStylesheet } from '@/lib/generation/kit/stylesheet';
import { normaliseTokens } from '@/lib/generation/kit/tokens';
import { designVariants, variantById } from '@/lib/generation/kit/variants';
import { withFontLink } from '@/lib/generation/kit/fonts-head';
import { handleRouteError, jsonError } from '@/lib/api';
import { builtWith } from '@/lib/generation/built-with';

export const runtime = 'nodejs';

const bodySchema = z.object({ variantId: z.enum(['soft', 'sharp', 'warm']) });

/**
 * Switching the site to a different look.
 *
 * One file. The design lives in the tokens and the words live in the sections,
 * so a variant rewrites styles.css and nothing else — which is why this is
 * instant, why it cannot damage anyone's content, and why it undoes cleanly
 * from version history.
 */
export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return jsonError('Sign in first', 401);

    const { data: project } = await supabase
      .from('projects')
      .select('id, design_system')
      .eq('id', id)
      .eq('user_id', user.id)
      .maybeSingle();
    if (!project) return jsonError('Project not found', 404);

    const tokens = normaliseTokens(project.design_system);
    return NextResponse.json({
      variants: designVariants(tokens).map((variant) => ({
        id: variant.id,
        name: variant.name,
        note: variant.note,
        // Enough to draw a swatch without shipping the whole token set.
        swatch: {
          bg: variant.tokens.palette.bg,
          surface: variant.tokens.palette.surface,
          ink: variant.tokens.palette.ink,
          accent: variant.tokens.palette.accent,
          radius: variant.tokens.radius,
        },
      })),
    });
  } catch (cause) {
    return handleRouteError(cause);
  }
}

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return jsonError('Sign in first', 401);

    // RLS scopes this to the caller, so a hit proves ownership.
    const { data: project } = await supabase
      .from('projects')
      .select('id, design_system')
      .eq('id', id)
      .eq('user_id', user.id)
      .maybeSingle();
    if (!project) return jsonError('Project not found', 404);

    const { variantId } = bodySchema.parse(await request.json());
    const variant = variantById(normaliseTokens(project.design_system), variantId);
    if (!variant) return jsonError('No such look', 422);

    const files = await getCurrentFiles(id);
    if (files.length === 0) return jsonError('This site has not been built yet.', 409);

    /**
     * The look changes the colours and the type. It must not change the site.
     *
     * This called renderStylesheet with the tokens alone, which takes the
     * other two arguments from their defaults — so every look switch quietly
     * swapped the site's own design template for the default one and, on a 3D
     * site, dropped every dimensional rule with it. The page kept its words
     * and lost its design, which is exactly what this route promises cannot
     * happen.
     *
     * The template is not on the project row; it is on the job that built it.
     */
    const { template, dimensional } = await builtWith(id);
    const stylesheet = renderStylesheet(variant.tokens, template, dimensional);
    const next = files.some((file) => file.path === 'styles.css')
      ? files.map((file) => (file.path === 'styles.css' ? { ...file, content: stylesheet } : file))
      : [...files, { path: 'styles.css', content: stylesheet }];

    // A look can change the typeface, and the link that loads it lives in each
    // page's head rather than in the stylesheet.
    const withFonts = next.map((file) =>
      file.path.endsWith('.html')
        ? { ...file, content: withFontLink(file.content, variant.tokens.fonts.googleHref) }
        : file,
    );

    const version = await createVersion({
      projectId: id,
      files: withFonts,
      source: 'visual_edit',
      label: `Look: ${variant.name}`,
      designSystem: variant.tokens as never,
    });

    const admin = createAdminClient();

    // Remembered on the project too, so the next variant is derived from the
    // look the site actually has rather than from the one it was born with.
    await admin
      .from('projects')
      .update({ design_system: variant.tokens as never })
      .eq('id', id);

    // And written into the conversation, because changing the look is a change
    // to the site. It left no trace in the chat at all: pick Sharp, watch the
    // preview repaint, reload, and the only evidence it had ever happened was
    // an unnamed entry in version history.
    await admin.from('chat_messages').insert([
      { project_id: id, role: 'user', content: `Use the ${variant.name} look` },
      {
        project_id: id,
        role: 'assistant',
        content: `Switched the site to the ${variant.name} look. Only the styling changed — every word and picture is as it was. Undo it from version history.`,
        version_id: version.id,
      },
    ]);

    return NextResponse.json({
      ok: true,
      versionId: version.id,
      name: variant.name,
      // What the chat should show now, so the browser does not have to guess at
      // the wording or reload to find out.
      message: `Switched the site to the ${variant.name} look. Only the styling changed — every word and picture is as it was. Undo it from version history.`,
    });
  } catch (cause) {
    return handleRouteError(cause);
  }
}
