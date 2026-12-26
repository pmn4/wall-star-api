/** Shared list pagination for admin read APIs — future Game/Group UIs can reuse the same shape. */

export type PaginationMeta = {
  limit: number;
  offset: number;
  total: number;
};

export type Paginated<T> = {
  items: T[];
  pagination: PaginationMeta;
};

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

export function parseListQuery(query: Record<string, unknown>): {
  limit: number;
  offset: number;
} {
  const rawLimit = Number(query.limit);
  const rawOffset = Number(query.offset);
  let limit = Number.isFinite(rawLimit) ? Math.floor(rawLimit) : DEFAULT_LIMIT;
  let offset = Number.isFinite(rawOffset) ? Math.floor(rawOffset) : 0;
  if (limit < 1) {
    limit = DEFAULT_LIMIT;
  }
  if (limit > MAX_LIMIT) {
    limit = MAX_LIMIT;
  }
  if (offset < 0) {
    offset = 0;
  }
  return { limit, offset };
}

export function paginated<T>(items: T[], total: number, limit: number, offset: number): Paginated<T> {
  return {
    items,
    pagination: { limit, offset, total },
  };
}