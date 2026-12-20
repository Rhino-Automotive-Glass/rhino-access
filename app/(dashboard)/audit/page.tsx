'use client';

import { useEffect, useReducer } from 'react';
import { useRouter } from 'next/navigation';
import { useRole } from '@/app/contexts/RoleContext';
import { auditSearch, startSearch } from '@/app/lib/audit/search';

const PAGE_SIZE = 50;

export default function AuditPage() {
  const { hasPermission, isLoading: authLoading } = useRole();
  const router = useRouter();
  const [state, dispatch] = useReducer(auditSearch, '', startSearch);
  const { filter, data: logs, total, hasMore, request, error } = state;
  const canView = hasPermission('access', 'view_audit_logs');
  const isLoading = request?.offset === 0;
  const isLoadingMore = !!request?.offset;
  const refresh = () => dispatch({ type: 'refresh' });

  useEffect(() => {
    if (!authLoading && !canView) router.push('/');
  }, [authLoading, canView, router]);

  useEffect(() => {
    if (authLoading || !canView || !request) return;
    const controller = new AbortController();
    const handle = setTimeout(async () => {
      const params = new URLSearchParams({
        limit: String(PAGE_SIZE), offset: String(request.offset),
      });
      if (filter.trim()) params.set('q', filter.trim());
      try {
        const res = await fetch(`/api/admin/audit?${params}`, {
          cache: 'no-store', signal: controller.signal,
        });
        const page = await res.json();
        if (!res.ok || !Array.isArray(page?.data) ||
            !Number.isInteger(page.total) || typeof page.hasMore !== 'boolean') {
          throw new Error('Invalid audit response');
        }
        if (!controller.signal.aborted) {
          const { data, total, hasMore } = page;
          dispatch({ type: 'success', request, page: { data, total, hasMore } });
        }
      } catch {
        if (!controller.signal.aborted) {
          dispatch({
            type: 'failure', request,
            message: request.offset ? 'Could not load more entries.' : 'Could not load the audit log.',
          });
        }
      }
    }, request.debounce ? 300 : 0);

    return () => {
      clearTimeout(handle);
      controller.abort();
    };
  }, [authLoading, canView, filter, request]);

  const actionColors: Record<string, string> = {
    create: 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/30',
    update: 'bg-blue-500/15 text-blue-300 ring-1 ring-inset ring-blue-500/30',
    delete: 'bg-red-500/15 text-red-300 ring-1 ring-inset ring-red-500/30',
    invite: 'bg-purple-500/15 text-purple-300 ring-1 ring-inset ring-purple-500/30',
    password_set: 'bg-amber-500/15 text-amber-300 ring-1 ring-inset ring-amber-500/30',
  };

  if (authLoading || !canView) return null;

  return (
    <main>
      <div className="mx-auto max-w-6xl px-4 sm:px-6 py-10">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-3xl font-bold text-white">Audit Log</h1>
            <p className="text-slate-300 mt-1">Track changes across the system</p>
          </div>
          <button onClick={refresh} className="btn btn-secondary btn-sm">
            Refresh
          </button>
        </div>

        <div className="card p-6">
          <div className="mb-4">
            <input
              type="text"
              placeholder="Search by action, resource type, ID, or user..."
              value={filter}
              aria-label="Search audit log"
              onChange={(e) => dispatch({ type: 'search', filter: e.target.value })}
              className="input-base max-w-sm"
            />
            {!isLoading && (!error || logs.length > 0) && (
              <p className="text-xs text-slate-400 mt-2">
                {total === 0
                  ? 'No matching entries'
                  : `Showing ${logs.length} of ${total} ${
                      total === 1 ? 'entry' : 'entries'
                    }${filter.trim() ? ' matching your search' : ''}`}
              </p>
            )}
          </div>

          {isLoading ? (
            <div className="flex justify-center py-12">
              <div className="animate-spin rounded-full h-8 w-8 border-2 border-white/10 border-t-blue-500" />
            </div>
          ) : error && !logs.length ? (
            <div role="alert" className="text-center text-slate-300 py-12">
              {error}
              <button onClick={refresh} className="btn btn-secondary btn-sm ml-3">Retry</button>
            </div>
          ) : logs.length === 0 ? (
            <p className="text-center text-slate-400 py-12">No audit log entries found</p>
          ) : (
            <div className="space-y-3">
              {logs.map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-start gap-4 p-4 rounded-lg border border-white/10 hover:bg-white/[0.03] transition-colors"
                >
                  <div className="flex-shrink-0 mt-0.5">
                    <span
                      className={`inline-flex px-2 py-0.5 text-xs font-semibold rounded-full ${
                        actionColors[entry.action] ?? 'bg-slate-500/15 text-slate-300 ring-1 ring-inset ring-slate-500/30'
                      }`}
                    >
                      {entry.action}
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-white">
                      {entry.resource_type}
                      {entry.resource_id && (
                        <span className="ml-2 text-slate-500 font-mono text-xs">
                          {entry.resource_id.slice(0, 8)}...
                        </span>
                      )}
                    </p>
                    <p className="text-xs text-slate-400 mt-0.5">
                      by {entry.user_email ?? 'system'}
                      {!entry.server_recorded && (
                        <span className="ml-2 text-amber-300">Legacy entry · unverified</span>
                      )}
                    </p>
                    {/* A delete has no new_data, so showing only that would
                        render the most important rows — access being revoked —
                        as an empty entry. Fall back to what was removed. */}
                    {(() => {
                      const payload = entry.new_data ?? entry.old_data;
                      if (!payload) return null;
                      return (
                        <pre className="mt-1 text-xs text-slate-400 overflow-hidden text-ellipsis max-w-full">
                          {!entry.new_data && entry.old_data ? 'removed: ' : ''}
                          {JSON.stringify(payload, null, 2).slice(0, 200)}
                        </pre>
                      );
                    })()}
                  </div>
                  <div className="flex-shrink-0 text-xs text-slate-500 whitespace-nowrap">
                    {new Date(entry.created_at).toLocaleString()}
                  </div>
                </div>
              ))}

              {hasMore && (
                <div className="pt-2 flex justify-center items-center gap-3">
                  {error && <span role="alert" className="text-slate-300">{error}</span>}
                  <button
                    onClick={() => dispatch({ type: 'more' })}
                    disabled={isLoadingMore}
                    className="btn btn-secondary btn-sm"
                  >
                    {isLoadingMore
                      ? 'Loading...'
                      : error ? 'Retry' : `Load ${Math.min(PAGE_SIZE, total - logs.length)} more`}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
