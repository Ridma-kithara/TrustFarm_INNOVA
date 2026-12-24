import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { EmptyState, ErrorState, LoadingBlock } from "./ui";

export type Column<T> = {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  sortValue?: (row: T) => string | number | null | undefined;
  searchValue?: (row: T) => string;
  className?: string;
  headerClassName?: string;
};

type Props<T> = {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string | number;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  emptyTitle?: string;
  emptyDescription?: ReactNode;
  emptyIcon?: ReactNode;
  emptyAction?: ReactNode;
  searchable?: boolean;
  searchPlaceholder?: string;
  searchValue?: (row: T) => string;
  filter?: (row: T) => boolean;
  toolbarExtra?: ReactNode;
  pageSize?: number;
  initialSort?: { key: string; dir: "asc" | "desc" };
  caption?: string;
  onRowClick?: (row: T) => void;
  activeRowKey?: string | number | null;
  initialLoadingRows?: number;
};

/**
 * Data table with integrated search, sortable headers, pagination and a
 * responsive card layout on small screens (each cell gets a data-label).
 */
export default function DataTable<T>({
  rows, columns, rowKey, loading, error, onRetry,
  emptyTitle = "Nothing here yet", emptyDescription, emptyIcon, emptyAction,
  searchable = true, searchPlaceholder = "Search…", searchValue, filter,
  toolbarExtra, pageSize = 10, initialSort, caption, onRowClick, activeRowKey,
  initialLoadingRows = 4,
}: Props<T>) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(initialSort ?? null);
  const [page, setPage] = useState(1);

  const searchFn = useMemo(() => {
    if (searchValue) return searchValue;
    return (row: T) => columns.map((c) => (c.searchValue ? c.searchValue(row) : String(c.sortValue?.(row) ?? ""))).join(" ");
  }, [columns, searchValue]);

  const processed = useMemo(() => {
    let out = rows;
    if (filter) out = out.filter(filter);
    const q = query.trim().toLowerCase();
    if (q) out = out.filter((row) => searchFn(row).toLowerCase().includes(q));
    if (sort) {
      const col = columns.find((c) => c.key === sort.key);
      if (col?.sortValue) {
        const dir = sort.dir === "asc" ? 1 : -1;
        out = [...out].sort((a, b) => {
          const av = col.sortValue!(a);
          const bv = col.sortValue!(b);
          if (av === bv) return 0;
          if (av === null || av === undefined) return 1;
          if (bv === null || bv === undefined) return -1;
          if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
          return String(av).localeCompare(String(bv), undefined, { numeric: true }) * dir;
        });
      }
    }
    return out;
  }, [rows, filter, query, sort, columns, searchFn]);

  const totalPages = Math.max(1, Math.ceil(processed.length / pageSize));
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);
  useEffect(() => { setPage(1); }, [query, filter, sort, rows.length]);

  const pageRows = processed.slice((page - 1) * pageSize, page * pageSize);

  const toggleSort = (key: string) => {
    setSort((prev) => {
      if (!prev || prev.key !== key) return { key, dir: "asc" };
      if (prev.dir === "asc") return { key, dir: "desc" };
      return null;
    });
  };

  const showSearch = searchable || searchValue !== undefined;

  return (
    <div className="table-block">
      {(showSearch || toolbarExtra) && (
        <div className="table-toolbar">
          {showSearch && (
            <div className="search-box">
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
              />
            </div>
          )}
          {toolbarExtra && <div className="table-filters">{toolbarExtra}</div>}
        </div>
      )}

      {loading && rows.length === 0 ? (
        <LoadingBlock label="Loading table" rows={initialLoadingRows} />
      ) : error && rows.length === 0 ? (
        <ErrorState message={error} onRetry={onRetry} />
      ) : processed.length === 0 ? (
        <EmptyState
          icon={emptyIcon}
          title={rows.length === 0 ? emptyTitle : "No matching results"}
          description={rows.length === 0 ? emptyDescription : "Adjust your search or filters to see more."}
          action={rows.length === 0 ? emptyAction : undefined}
        />
      ) : (
        <>
          <div className="table-wrap">
            <table className="data-table">
              {caption && <caption className="sr-only">{caption}</caption>}
              <thead>
                <tr>
                  {columns.map((col) => {
                    const active = sort?.key === col.key;
                    const sortable = Boolean(col.sortValue);
                    return (
                      <th key={col.key} scope="col" className={col.headerClassName} aria-sort={active ? (sort!.dir === "asc" ? "ascending" : "descending") : undefined}>
                        {sortable ? (
                          <button type="button" className={`th-sort${active ? " is-active" : ""}`} onClick={() => toggleSort(col.key)}>
                            <span>{col.header}</span>
                            {active ? (sort!.dir === "asc" ? <ArrowUp size={13} aria-hidden="true" /> : <ArrowDown size={13} aria-hidden="true" />) : <ArrowUpDown size={13} aria-hidden="true" />}
                          </button>
                        ) : col.header}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row) => {
                  const key = rowKey(row);
                  const clickable = Boolean(onRowClick);
                  return (
                    <tr
                      key={key}
                      className={`${clickable ? "is-clickable" : ""}${activeRowKey === key ? " is-selected" : ""}`.trim() || undefined}
                      onClick={clickable ? () => onRowClick!(row) : undefined}
                    >
                      {columns.map((col, ci) => (
                        <td key={col.key} data-label={col.header} className={col.className}>
                          {clickable && ci === 0 ? (
                            <button
                              type="button"
                              className="row-link"
                              onClick={(e) => { e.stopPropagation(); onRowClick!(row); }}
                            >
                              {col.render(row)}
                            </button>
                          ) : col.render(row)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="table-foot">
            <span className="muted small">
              {processed.length === 1 ? "1 result" : `${(page - 1) * pageSize + 1}–${Math.min(processed.length, page * pageSize)} of ${processed.length}`}
            </span>
            {totalPages > 1 && (
              <nav className="pager" aria-label="Pagination">
                <button type="button" className="pager-btn" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} aria-label="Previous page">
                  <ChevronLeft size={16} />
                </button>
                <span className="pager-label" aria-live="polite">Page {page} of {totalPages}</span>
                <button type="button" className="pager-btn" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} aria-label="Next page">
                  <ChevronRight size={16} />
                </button>
              </nav>
            )}
          </div>
        </>
      )}
    </div>
  );
}
