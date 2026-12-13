import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { canAskAgain, rejectReason } from '@/lib/credit-requests';
import { creditsForSpend } from '@/lib/plans';
import { RATE_LIMITS, rateLimitUser } from '@/lib/rate-limit';
import { handleRouteError, jsonError } from '@/lib/api';

export const runtime = 'nodejs';

const schema = z.object({
  /** In paise, so the form and the plan talk about the same thing. */
  paise: z.number().int(),
  note: z.string().trim().max(400).optional(),
});

/**
 * "Add credits", from the owner's side.
 *
 * It records the ask; it does not charge anybody. There is no one-off payment
 * flow in Lumen, and a button that looked like a checkout and silently did not
 * take money would be the worst version of this.
 */
export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return jsonError('Sign in first', 401);

    const limit = await rateLimitUser(
      user.id,
      `credit-request:${user.id}`,
      RATE_LIMITS.creditRequest.limit,
      RATE_LIMITS.creditRequest.windowSeconds,
    );
    if (!limit.allowed) return jsonError('One request at a time, please.', 429);

    let body: z.infer<typeof schema>;
    try {
      body = schema.parse(await request.json());
    } catch {
      return jsonError('Choose how much to add.', 422);
    }

    const refused = rejectReason(body.paise);
    if (refused) return jsonError(refused, 422);

    // One open request at a time. Pressing the button twice is what people do
    // when a form looks like it did nothing.
    const { data: last } = await supabase
      .from('credit_requests')
      .select('status, created_at')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const allowed = canAskAgain(last ?? null);
    if (!allowed.ok) return jsonError(allowed.reason, 409);

    // RLS scopes the insert to the caller and refuses any status but pending,
    // so this cannot write a request on somebody else's account or a granted
    // one on its own.
    const { error } = await supabase.from('credit_requests').insert({
      user_id: user.id,
      credits: creditsForSpend(body.paise),
      note: body.note ?? null,
    });
    if (error) return jsonError('Could not send that just now. Try again in a moment.', 500);

    return NextResponse.json({ ok: true, credits: creditsForSpend(body.paise) });
  } catch (cause) {
    return handleRouteError(cause);
  }
}
