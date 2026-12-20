interface AuditEntry {
  id: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  old_data: Record<string, unknown> | null;
  new_data: Record<string, unknown> | null;
  user_id: string | null;
  user_email: string | null;
  server_recorded: boolean;
  created_at: string;
}

interface AuditPage {
  data: AuditEntry[];
  total: number;
  hasMore: boolean;
}

interface PageRequest {
  offset: number;
  debounce: boolean;
}

interface SearchState extends AuditPage {
  filter: string;
  request: PageRequest | null;
  error: string | null;
}

type Action =
  | { type: 'search'; filter: string }
  | { type: 'refresh' | 'more' }
  | { type: 'success'; request: PageRequest; page: AuditPage }
  | { type: 'failure'; request: PageRequest; message: string };

export function startSearch(filter: string, debounce = false): SearchState {
  return {
    filter, data: [], total: 0, hasMore: false, error: null,
    request: { offset: 0, debounce },
  };
}

export function auditSearch(state: SearchState, action: Action): SearchState {
  switch (action.type) {
    case 'search':
      return startSearch(action.filter, true);
    case 'refresh':
      return startSearch(state.filter);
    case 'more':
      if (state.request || !state.hasMore) return state;
      return { ...state, error: null, request: { offset: state.data.length, debounce: false } };
    case 'failure':
      if (state.request !== action.request) return state;
      return { ...state, request: null, error: action.message };
    case 'success':
      // Request identity also distinguishes refreshes of the same filter.
      if (state.request !== action.request) return state;
      return {
        ...state, ...action.page, request: null,
        data: [...state.data, ...action.page.data],
      };
  }
}
