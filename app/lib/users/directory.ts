interface SearchableUser {
  email: string;
  roleHidden?: boolean;
  role_display_name: string | null;
}

export function directoryPage<T extends SearchableUser>(
  users: T[], search: string, requestedPage: number, pageSize = 50
) {
  const query = search.trim().toLowerCase();
  const matches = users.filter((user) =>
    user.email.toLowerCase().includes(query) ||
    (!user.roleHidden && (user.role_display_name ?? 'No role').toLowerCase().includes(query))
  );
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const page = Math.min(requestedPage, pages);
  const start = (page - 1) * pageSize;
  return { rows: matches.slice(start, start + pageSize), page, pages, total: matches.length };
}
