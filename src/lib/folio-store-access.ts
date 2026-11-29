import "server-only";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/notes-store-context";
import { NotesNotFoundError } from "@/lib/notes-errors";
import { isUuid } from "@/lib/notes-model";
import {
  deriveFolioPlacement,
  folioSpacePath,
  defaultFolioPageState,
  type FolioSpace,
  type FolioSpaceKind,
  type FolioNoteMetadata,
} from "@/lib/folio-model";

export type FolioBoardReader = (boardId: string) => Promise<boolean>;
export type FolioSpaceRow = {
  id: string;
  kind: FolioSpaceKind;
  title: string;
  owner_user_id: string | null;
  parent_id: string | null;
  board_id: string | null;
  task_id: string | null;
  is_root: boolean;
  inactive: boolean;
  page_note_id: string | null;
  target_board_id: string | null;
  target_deleted?: boolean;
  legacy_notebook_id?: string | null;
  target_board_type?: "personal" | "team" | null;
  target_board_title?: string;
  target_board_owner_user_id?: string | null;
  target_board_owner_name?: string | null;
  target_board_team_name?: string | null;
};
export const folioSpaceSelect = `SELECT s.*, l.inactive, t.board_id AS target_board_id, t.deleted_at IS NOT NULL AS target_deleted,
  CASE WHEN s.kind='board' THEN b.title WHEN s.kind='task' THEN t.title ELSE s.title END AS title,
  n.id AS page_note_id, b.board_type AS target_board_type, b.title AS target_board_title,
  b.owner_user_id AS target_board_owner_user_id,
  board_owner.display_name AS target_board_owner_name,
  board_team.name AS target_board_team_name
  FROM folio_spaces s
  JOIN folio_space_lifecycle l ON l.id=s.id
  LEFT JOIN tasks t ON t.id=s.task_id
  LEFT JOIN boards b ON b.id=COALESCE(s.board_id,t.board_id)
  LEFT JOIN users board_owner ON board_owner.id=b.owner_user_id
  LEFT JOIN teams board_team ON board_team.id=b.owner_team_id
  LEFT JOIN notes n ON n.folio_page_space_id=s.id`;

// Active placements are only used to organize the visible Folio workspace.
export const folioActiveConnectionsCte = `active_folio_connections AS MATERIALIZED (
  SELECT note_id,space_id,kind,owner_user_id FROM folio_active_connections)`;

export function folioDocumentAccessSql(alias: string, actor: string, boards: string) {
  return `(${alias}.id IN (
    SELECT note_id FROM folio_document_grants
    WHERE kind='shared' OR board_id=ANY(${boards}::uuid[])
  ) OR (${alias}.owner_user_id=${actor} AND ${alias}.id IN (
    SELECT note_id FROM folio_document_grants WHERE kind='personal'
  )))`;
}

export type FolioDocumentGrant = {
  spaceId: string | null;
  kind: FolioSpaceKind;
  boardId: string | null;
};

export async function loadFolioDocumentGrants(client: PoolClient, ids: string[]) {
  const grants = new Map<string, FolioDocumentGrant[]>();
  if (!ids.length) return grants;
  const { rows } = await client.query<FolioDocumentGrant & { noteId: string }>(
    `SELECT note_id AS "noteId", space_id AS "spaceId", kind, board_id AS "boardId"
     FROM folio_document_grants WHERE note_id=ANY($1::uuid[])`, [ids],
  );
  for (const { noteId, ...grant } of rows) {
    const existing = grants.get(noteId) ?? [];
    existing.push(grant);
    grants.set(noteId, existing);
  }
  return grants;
}

export async function canSeeFolioSpace(
  row: FolioSpaceRow,
  actor: Actor,
  canReadBoard: FolioBoardReader,
  includeRecycled = false,
) {
  if (row.target_deleted && !includeRecycled) return false;
  if (row.kind === "personal") return row.owner_user_id === actor.id;
  if (row.kind === "shared") return true;
  const boardId = row.kind === "board" ? row.board_id : row.target_board_id;
  return Boolean(boardId && (await canReadBoard(boardId)));
}

export function mapFolioSpace(row: FolioSpaceRow): FolioSpace {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    parentId: row.parent_id,
    ownerUserId: row.owner_user_id,
    boardId: row.kind === "task" ? row.target_board_id : row.board_id,
    taskId: row.task_id,
    root: row.is_root,
    archived: row.inactive || Boolean(row.target_deleted),
    pageNoteId: row.page_note_id,
    legacyNotebookId: row.legacy_notebook_id,
    canDelete: !row.is_root && (row.kind === "personal" || row.kind === "shared"),
    ...((row.kind === "board" || row.kind === "task") && row.target_board_type ? {
      boardType: row.target_board_type,
      boardTitle: row.target_board_title,
      boardOwnerUserId: row.target_board_owner_user_id,
      boardOwnerDisplayName: row.target_board_owner_name,
      boardOwnerTeamName: row.target_board_team_name,
    } : {}),
    canManage:
      !row.inactive &&
      !row.legacy_notebook_id &&
      (row.kind === "personal" || row.kind === "shared"),
  };
}

export async function visibleFolioSpaces(
  client: PoolClient,
  actor: Actor,
  canReadBoard: FolioBoardReader,
  includeRecycled = false,
) {
  const rows = (
    await client.query<FolioSpaceRow>(
      `${folioSpaceSelect}
    WHERE s.owner_user_id IS NULL OR s.owner_user_id=$1 ORDER BY lower(s.title),s.id`,
      [actor.id],
    )
  ).rows;
  const visible: FolioSpace[] = [];
  for (const row of rows)
    if (await canSeeFolioSpace(row, actor, canReadBoard, includeRecycled))
      visible.push(mapFolioSpace(row));
  return visible;
}

export async function requireFolioSpace(
  client: PoolClient,
  actor: Actor,
  id: string,
  canReadBoard: FolioBoardReader,
  includeRecycled = false,
) {
  if (!isUuid(id)) throw new NotesNotFoundError("Space not found.");
  const row = (
    await client.query<FolioSpaceRow>(`${folioSpaceSelect} WHERE s.id=$1`, [id])
  ).rows[0];
  if (!row || !(await canSeeFolioSpace(row, actor, canReadBoard, includeRecycled)))
    throw new NotesNotFoundError("Space not found.");
  return row;
}

type FolioAccessRow = {
  id: string;
  owner_user_id: string;
  folio_kind?: string | null;
  folio_page_space_id?: string | null;
};

export async function folioNoteAccess(
  client: PoolClient, actor: Actor, row: FolioAccessRow,
  canReadBoard: FolioBoardReader, canEditBoard?: FolioBoardReader,
) {
  return (await folioNoteAccessBatch(client, actor, [row], canReadBoard, canEditBoard)).get(row.id)!;
}

export async function folioNoteAccessBatch(
  client: PoolClient, actor: Actor, rows: FolioAccessRow[],
  canReadBoard: FolioBoardReader, canEditBoard?: FolioBoardReader,
) {
  const result = new Map<string, { canRead: boolean; canEdit: boolean }>(
    rows.map(row => [row.id, { canRead: false, canEdit: false }]),
  );
  if (actor.isDisabled || !rows.length) return result;
  const documents = rows.filter(row => row.folio_kind === "document").map(row => row.id);
  const grants = await loadFolioDocumentGrants(client, documents);
  const pages = rows.filter(row => row.folio_kind === "space_page" && row.folio_page_space_id);
  const spaces = pages.length ? new Map((await client.query<FolioSpaceRow>(
    `${folioSpaceSelect} WHERE s.id=ANY($1::uuid[])`, [pages.map(row => row.folio_page_space_id)],
  )).rows.map(space => [space.id, space])) : new Map<string, FolioSpaceRow>();

  for (const row of rows) {
    if (row.folio_kind === "space_page") {
      const space = row.folio_page_space_id && spaces.get(row.folio_page_space_id);
      if (!space || !await canSeeFolioSpace(space, actor, canReadBoard)) continue;
      const boardId = space.board_id ?? space.target_board_id;
      result.set(row.id, { canRead: true,
        canEdit: !space.inactive && (!boardId || Boolean(await canEditBoard?.(boardId))),
      });
    } else if (row.folio_kind === "document") {
      const placements = grants.get(row.id) ?? [];
      let canRead = placements.some(grant => grant.kind === "shared" ||
        grant.kind === "personal" && row.owner_user_id === actor.id);
      let canEdit = canRead;
      for (const boardId of new Set(placements.flatMap(grant => grant.boardId ? [grant.boardId] : []))) {
        canRead = canRead || await canReadBoard(boardId);
        canEdit = canEdit || Boolean(await canEditBoard?.(boardId));
        if (canRead && canEdit) break;
      }
      result.set(row.id, { canRead, canEdit: canRead && canEdit });
    }
  }
  return result;
}

type FolioMetadataRow = {
  id: string;
  folio_kind?: "document" | "space_page" | null;
  folio_page_space_id?: string | null;
  folio_page_state?: FolioNoteMetadata["pageState"];
};
export async function loadFolioMetadataBatch(
  client: PoolClient,
  actor: Actor,
  rows: FolioMetadataRow[],
  canReadBoard: FolioBoardReader,
) {
  const result = new Map<string, FolioNoteMetadata>();
  if (!rows.length) return result;
  const ids = rows.map((r) => r.id);
  const grants = await loadFolioDocumentGrants(client, ids);
  // The note editor shows archived placements so their audience can be managed.
  const placements = await client.query<{ note_id: string; space_id: string }>(
    "SELECT note_id,space_id FROM folio_connections WHERE note_id=ANY($1::uuid[])",
    [ids],
  );
  const favorites = await client.query<{ note_id: string }>(
    "SELECT note_id FROM folio_favorites WHERE user_id=$1 AND note_id=ANY($2::uuid[])",
    [actor.id, ids],
  );
  const visible = await visibleFolioSpaces(client, actor, canReadBoard, true);
  const favored = new Set(favorites.rows.map((f) => f.note_id));
  const connections = new Map<string, typeof placements.rows>();
  for (const c of placements.rows) {
    const list = connections.get(c.note_id) ?? [];
    list.push(c);
    connections.set(c.note_id, list);
  }
  for (const row of rows) {
    const placementIds = new Set((connections.get(row.id) ?? []).map(c => c.space_id));
    const pageSpace = visible.find((s) => s.id === row.folio_page_space_id);
    result.set(row.id, {
      kind: row.folio_kind === "space_page" ? "space_page" : "document",
      ...(row.folio_kind === "space_page"
        ? {
            audience:
              pageSpace?.kind === "personal"
                ? ("personal" as const)
                : pageSpace?.kind === "shared" ? ("public" as const) : ("board" as const),
            unconnected: false,
          }
        : deriveFolioPlacement(grants.get(row.id) ?? [])),
      favorite: favored.has(row.id),
      connections: visible
        .filter((s) => placementIds.has(s.id))
        .map((s) => ({
          id: s.id,
          kind: s.kind,
          title: s.title,
          parentId: s.parentId,
          archived: s.archived,
          path: folioSpacePath(visible, s.id, actor.id),
          taskId: s.taskId,
          boardId: s.boardId,
          boardType: s.boardType,
          boardTitle: s.boardTitle,
          boardOwnerUserId: s.boardOwnerUserId,
          boardOwnerDisplayName: s.boardOwnerDisplayName,
          boardOwnerTeamName: s.boardOwnerTeamName,
        })),
      pageSpaceId: row.folio_page_space_id ?? null,
      pageState: row.folio_page_state ?? { ...defaultFolioPageState },
    });
  }
  return result;
}
export async function loadFolioMetadata(
  client: PoolClient,
  actor: Actor,
  row: FolioMetadataRow,
  canReadBoard: FolioBoardReader,
) {
  return (await loadFolioMetadataBatch(client, actor, [row], canReadBoard)).get(
    row.id,
  )!;
}
