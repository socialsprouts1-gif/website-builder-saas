'use client';

import { useState, useTransition } from 'react';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';

export interface PendingRequest {
  id: string;
  email: string;
  credits: number;
  note: string | null;
  createdAt: string;
}

/**
 * Top-ups waiting for an answer.
 *
 * At the top of the users screen rather than on a page of its own: a request
 * nobody sees is the same as no button at all, and this is the screen that is
 * already open when somebody is thinking about an account.
 */
export function CreditRequests({
  requests,
  onResolve,
}: {
  requests: PendingRequest[];
  /** The server action. Same shape as every other action on this screen. */
  onResolve: (
    id: string,
    decision: 'granted' | 'declined',
  ) => Promise<{ ok: boolean; message: string }>;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string[]>([]);

  const open = requests.filter((request) => !done.includes(request.id));
  if (open.length === 0) return null;

  function resolve(id: string, decision: 'granted' | 'declined') {
    setError(null);
    startTransition(async () => {
      const result = await onResolve(id, decision);
      if (!result.ok) setError(result.message);
      else setDone((current) => [...current, id]);
    });
  }

  return (
    <Card className="mb-6 space-y-4 border-accent/40">
      <div>
        <h2 className="font-display text-xl text-ink-primary">
          Credit requests · {open.length}
        </h2>
        <p className="mt-1 text-[15px] text-ink-secondary">
          Accounts that have spent their plan&rsquo;s month and asked for more. Granting adds the
          credits as a dated grant, the same as adding them by hand.
        </p>
      </div>

      {error ? (
        <p className="rounded-[10px] border border-[#e5735a]/30 bg-[#e5735a]/10 px-4 py-3 text-[15px] text-[#e5735a]">
          {error}
        </p>
      ) : null}

      <ul className="space-y-3">
        {open.map((request) => (
          <li
            key={request.id}
            className="flex flex-wrap items-center gap-3 rounded-[10px] border border-hairline px-4 py-3"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15.5px] text-ink-primary">{request.email}</p>
              <p className="text-[14px] text-ink-muted">
                {request.credits} credits · {new Date(request.createdAt).toLocaleDateString()}
                {request.note ? ` · “${request.note}”` : ''}
              </p>
            </div>
            <Button size="sm" disabled={pending} onClick={() => resolve(request.id, 'granted')}>
              Grant
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={pending}
              onClick={() => resolve(request.id, 'declined')}
            >
              Decline
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
