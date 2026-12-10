/*
<MODULE_CONTRACT>
<purpose>M18-T02 — scoped search. Rebuildable SQLite FTS5 index over authorized text only. Permission filter runs BEFORE ranking: a query first restricts to entries the caller's scope may see, then FTS ranks</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M18-T02 — scoped search.
 * Rebuildable SQLite FTS5 index over authorized text only. Permission
 * filter runs BEFORE ranking: a query first restricts to entries the
 * caller's scope may see, then FTS ranks inside that set — a cross-client
 * search cannot even learn that metadata exists. Parameterized queries
 * only; stable ID tie-break; invalidation by exact revision.
 */
import { DatabaseSync } from "node:sqlite";
import { MotionError } from "../errors.js";
import type { Ref, Scope } from "../domain/records.js";

export interface IndexEntry {
  id: string;
  revision: string;
  scope: Scope;
  kind: string;
  text: string; // authorized description only — never private payload
  tags: string[];
  source_time?: string;
}

export interface SearchHit {
  id: string;
  revision: string;
  kind: string;
  score: number;
}

export class ScopeIndex {
  private db: DatabaseSync;

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE entries(
        id TEXT NOT NULL, revision TEXT NOT NULL, scope_kind TEXT NOT NULL,
        scope_id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
        tags TEXT NOT NULL, source_time TEXT,
        PRIMARY KEY(id, revision)
      );
      CREATE VIRTUAL TABLE fts USING fts5(text, tags, content='entries', content_rowid='rowid');
    `);
    // external-content FTS + explicit triggers keep the index rebuildable
    // and exactly in sync with the entries table
    this.db.exec(`
      CREATE TRIGGER entries_ai AFTER INSERT ON entries BEGIN
        INSERT INTO fts(rowid, text, tags) VALUES (new.rowid, new.text, new.tags);
      END;
      CREATE TRIGGER entries_ad AFTER DELETE ON entries BEGIN
        INSERT INTO fts(fts, rowid, text, tags) VALUES('delete', old.rowid, old.text, old.tags);
      END;
      CREATE TRIGGER entries_au AFTER UPDATE ON entries BEGIN
        INSERT INTO fts(fts, rowid, text, tags) VALUES('delete', old.rowid, old.text, old.tags);
        INSERT INTO fts(rowid, text, tags) VALUES (new.rowid, new.text, new.tags);
      END;
    `);
  }

  /** Index an entry at an exact revision — same id+revision replaces. */
  indexScope(entry: IndexEntry): void {
    this.db.prepare("INSERT OR REPLACE INTO entries VALUES (?,?,?,?,?,?,?,?)").run(
      entry.id, entry.revision, entry.scope.kind, entry.scope.id, entry.kind,
      entry.text, entry.tags.join(" "), entry.source_time ?? null,
    );
  }

  /** Invalidate a specific id+revision — a stale revision stays indexed
     but is never returned when the caller pins the current revision. */
  invalidate(id: string, revision: string): void {
    this.db.prepare("DELETE FROM entries WHERE id=? AND revision=?").run(id, revision);
  }

  /** Search INSIDE the caller's visible scope first, then rank — the
   *  scope predicate is part of the query, never post-filtered. */
  search(query: string, visible: ReadonlyArray<Scope>, opts: { kind?: string; currentRevisionOf?: (id: string) => string | null; limit?: number } = {}): SearchHit[] {
    const limit = opts.limit ?? 12;
    const scopes = visible.length ? visible : [{ kind: "__none__", id: "__none__" }];
    const scopeClause = scopes.map(() => "(scope_kind=? AND scope_id=?)").join(" OR ");
    const params: string[] = [];
    for (const s of scopes) params.push(s.kind, s.id);
    const kindClause = opts.kind ? " AND e.kind=?" : "";
    if (opts.kind) params.push(opts.kind);
    const q = `
      SELECT e.id, e.revision, e.kind, bm25(fts) AS score
      FROM fts JOIN entries e ON e.rowid = fts.rowid
      WHERE fts MATCH ? AND (${scopeClause})${kindClause}
      ORDER BY score ASC, e.id ASC LIMIT ?`;
    const stmt = this.db.prepare(q);
    const rows = stmt.all(query, ...params, limit * 4) as Array<{ id: string; revision: string; kind: string; score: number }>;
    const hits: SearchHit[] = [];
    for (const r of rows) {
      if (opts.currentRevisionOf && opts.currentRevisionOf(r.id) !== r.revision) continue; // stale revision
      hits.push({ id: r.id, revision: r.revision, kind: r.kind, score: r.score });
      if (hits.length >= limit) break;
    }
    return hits;
  }

  close(): void {
    this.db.close();
  }
}
