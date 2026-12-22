import 'server-only';
import { createAdminClient } from '@/lib/supabase/admin';
import { blueprintById, blueprintDesign, blueprintIsThreeD } from '@/lib/templates';
import { DEFAULT_TEMPLATE, type Template } from './kit/templates';

/**
 * The design a site was actually built with.
 *
 * A project row carries its tokens — the colours, the type, the radius — and
 * nothing about the template those tokens were poured into, or whether the
 * site is one of the dimensional ones. That lives on the job that built it.
 *
 * Anything that re-renders a stylesheet after the build has to ask, because
 * rendering one without these is not a smaller change: it is a different site
 * with the same words. A look switch did exactly that until it called this.
 */
export interface BuiltWith {
  template: Template;
  /** Whether the site carries the 3D treatment, which lives in its own rules. */
  dimensional: boolean;
}

export async function builtWith(projectId: string): Promise<BuiltWith> {
  const supabase = createAdminClient();

  // The most recent build, not the first: a site rebuilt onto another
  // blueprint is wearing the newer one.
  const { data } = await supabase
    .from('generation_jobs')
    .select('blueprint_id')
    .eq('project_id', projectId)
    .not('blueprint_id', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const blueprint = blueprintById(data?.blueprint_id ?? null);
  // No blueprint is the ordinary case for a site built from a prompt alone,
  // and the default template is the right answer for it.
  if (!blueprint) return { template: DEFAULT_TEMPLATE, dimensional: false };

  return { template: blueprintDesign(blueprint), dimensional: blueprintIsThreeD(blueprint) };
}
