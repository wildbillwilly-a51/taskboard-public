import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { getPool } from "../src/lib/db";
import { NotesNotFoundError, createNote, getNote, getNoteAttachmentDownload, updateNote } from "../src/lib/notes-store";
import { browseFolioTasks, changeFolioConnection, createFolioNote, createFolioSpace, folioHistory, getFolioHistoryVersion, getFolioLibrary, listFolioNotes, manageFolioSpace, manageFolioSpaces, searchFolioTargets } from "../src/lib/folio-store";
import { discoverFolio, setFolioFeatures } from "../src/lib/folio-discovery-store";
import { createTemplateNote } from "../src/lib/folio-template-store";
import { BoardAccessError } from "../src/lib/board-access";
import { addPersonalBoardMember, getBoardPrivacySettings, getBoardStateFromDatabase, listPersonalBoardMemberCandidates, listPersonalBoardMembers, updateBoardPrivacySettings } from "../src/lib/taskboard-store";
import type { TaskboardUserIdentity } from "../src/lib/taskboard-request";
import { isLocalVisualDatabase } from "./helpers/visual-database";

test("administration is separate from board grants and Personal note access", { skip: process.env.FOLIO_DB_TEST !== "1" }, async () => {
  assert.ok(isLocalVisualDatabase(new URL(process.env.DATABASE_URL!)));
  const pool = getPool()!;
  const identity = (role: "standard" | "admin"): TaskboardUserIdentity & { id: string } => {
    const id = randomUUID();
    return { id, email: `${id}@example.invalid`, username: id, displayName: id, role, authMode: "authelia", authProvider: "authelia", isDisabled: false };
  };
  const owner = identity("standard"), admin = identity("admin");
  let boardId = "";
  try {
    for (const u of [owner, admin]) await pool.query("INSERT INTO users(id,email,username,display_name,role) VALUES($1,$2,$3,$4,$5)", [u.id,u.email,u.username,u.displayName,u.role]);
    boardId = randomUUID();
    await pool.query("INSERT INTO boards(id,title,board_type,owner_user_id) VALUES($1,'Same board name','personal',$2)", [boardId,owner.id]);
    const taskId = randomUUID();
    await pool.query("INSERT INTO tasks(id,board_id,title,status,sort_order) VALUES($1,$2,'Owner task','todo',1)", [taskId,boardId]);
    const legacy = await createNote(owner, { title: "Owner personal note" });
    const library = await getFolioLibrary(owner);
    const personal = await createFolioNote(owner, { personalSpaceId: library.rootSpaceId });
    assert.equal(personal.folio?.audience, "personal");
    const publicNote = await createFolioNote(owner);
    const taskSpace = (await browseFolioTasks(owner,boardId)).spaces[0];
    const hidden = (e: unknown) => e instanceof NotesNotFoundError;
    const boardNote = await createFolioNote(owner, {
      title: "Private task runbook",
      spaceId: taskSpace.id,
      expectedKind: "task",
    });
    assert.equal(boardNote.folio?.audience, "board");
    const mixed = await createFolioNote(owner, { spaceId: library.rootSpaceId, expectedKind: "personal" });
    const taskConsent = await changeFolioConnection(owner, mixed.id, taskSpace.id, true, { expectedKind: "task" });
    const boardConsent = ('board:' + boardId) as `board:${string}`;
    assert.equal(taskConsent.confirmAudience, boardConsent);
    assert.equal(taskConsent.boardTitle, "Same board name");
    // Confirmation for a different board (or for workspace sharing) cannot authorize this target.
    for (const confirmAudience of ["public", ('board:' + randomUUID()) as `board:${string}`] as const) {
      assert.equal((await changeFolioConnection(owner, mixed.id, taskSpace.id, true, {
        expectedKind: "task", confirmAudience,
      })).confirmAudience, boardConsent);
    }
    await changeFolioConnection(owner, mixed.id, taskSpace.id, true, {
      expectedKind: "task", confirmAudience: boardConsent,
    });
    await assert.rejects(getNote(admin, mixed.id), hidden);
    assert.equal((await getNote(owner, mixed.id)).folio?.audience, "board");
    assert.equal((await discoverFolio(admin, { q: "Private task runbook" })).notes.some(note => note.id === boardNote.id), false);
    await setFolioFeatures(owner, boardNote.id, { isTemplate: true });
    await assert.rejects(createTemplateNote(owner, { sourceId: boardNote.id }), /already has access/);
    const boardCopy = await createTemplateNote(owner, { sourceId: boardNote.id, destination: taskSpace.id });
    assert.equal(boardCopy.folio?.audience, "board");

    const shared = await createFolioSpace(owner, { title: "Consent test", parentId: null, personal: false });
    const lastPersonal = await createFolioNote(owner, { personalSpaceId: library.rootSpaceId });
    await assert.rejects(createFolioNote(owner, { personalSpaceId: shared.id }), { code: "folio_space_changed" });
    assert.equal((await changeFolioConnection(owner, lastPersonal.id, shared.id, true)).confirmAudience, "public");
    const detached = await changeFolioConnection(owner, lastPersonal.id, library.rootSpaceId, false);
    assert.equal(detached.note?.folio?.unconnected, true);
    assert.equal(detached.note?.folio?.audience, "personal");
    await assert.rejects(getNote(admin, lastPersonal.id), hidden);

    const onlyFolder = await createFolioSpace(owner, { title: "Personal test", parentId: library.rootSpaceId, personal: true });
    const folderNote = await createFolioNote(owner, { personalSpaceId: onlyFolder.id });
    await manageFolioSpaces(owner, [onlyFolder.id, shared.id], { remove: true });
    assert.equal((await getNote(owner, folderNote.id)).folio?.unconnected, true);
    await assert.rejects(getNote(admin, folderNote.id), hidden);
    const absentBoard = (e: unknown) => e instanceof BoardAccessError && e.status === 404;
    await assert.rejects(getBoardStateFromDatabase(admin,{boardId}), (e: unknown) => e instanceof BoardAccessError && e.status === 403);
    assert.equal((await getFolioLibrary(admin)).spaces.some(s=>s.boardId===boardId),false);
    assert.equal((await searchFolioTargets(admin,"Same board")).spaces.some(s=>s.boardId===boardId),false);
    for (const note of [legacy, personal, boardNote, mixed]) {
      await assert.rejects(getNote(admin,note.id),hidden);
      await assert.rejects(updateNote(admin,note.id,{title:"Forbidden"}),hidden);
      await assert.rejects(getNoteAttachmentDownload(admin,note.id,randomUUID()),hidden);
      await assert.rejects(folioHistory(admin,note.id),hidden);
      await assert.rejects(getFolioHistoryVersion(admin,note.id,randomUUID()),hidden);
    }
    const listed = await listFolioNotes(admin,{view:{kind:"home"}});
    assert.equal(listed.notes.some(n=>n.id===personal.id),false);
    assert.equal((await getNote(admin,publicNote.id)).folio?.audience,"public");
    for (const role of [null,"viewer","editor","owner"] as const) {
      await pool.query("DELETE FROM board_members WHERE board_id=$1 AND user_id=$2",[boardId,admin.id]);
      if(role) await pool.query("INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,$3)",[boardId,admin.id,role]);
      for (const op of [()=>getBoardPrivacySettings(admin,boardId),()=>updateBoardPrivacySettings(admin,boardId,{personalVisibility:"private",personalVisibilityTeamId:null}),()=>listPersonalBoardMembers(admin,boardId),()=>listPersonalBoardMemberCandidates(admin,boardId,"Owner"),()=>addPersonalBoardMember(admin,boardId,{userId:admin.id,role:"editor"})]) await assert.rejects(op(),absentBoard);
      if(role) {
        const state = await getBoardStateFromDatabase(admin,{boardId});
        assert.equal(state?.boardAccess.level,role);
        assert.equal(state?.boardAccess.source,"board_member");
        assert.equal((await browseFolioTasks(admin,boardId)).spaces[0].boardId,boardId);
      }
      if (role) {
        assert.equal((await getNote(admin, boardNote.id)).canEdit, role !== "viewer");
        assert.equal((await getNote(admin, mixed.id)).canEdit, role !== "viewer");
        assert.equal((await listFolioNotes(admin, { view: { kind: "home" }, query: "Private task runbook" }))
          .notes.some(note => note.id === boardNote.id), true);
        assert.equal((await discoverFolio(admin, { q: "Private task runbook" }))
          .notes.some(note => note.id === boardNote.id), true);
        if (role === "viewer") {
          await assert.rejects(createFolioNote(admin, { spaceId: taskSpace.id, expectedKind: "task" }));
          await assert.rejects(changeFolioConnection(admin, publicNote.id, taskSpace.id, true));
        }
      } else {
        await assert.rejects(getNote(admin, boardNote.id), hidden);
      }
      await assert.rejects(getNote(admin,personal.id),hidden);
    }
    await pool.query("DELETE FROM board_members WHERE board_id=$1 AND user_id=$2", [boardId, admin.id]);
    await pool.query("UPDATE tasks SET deleted_at=now() WHERE id=$1", [taskId]);
    await assert.rejects(getNote(admin, boardNote.id), hidden);
    const archived = await getNote(owner, boardNote.id);
    assert.equal(archived.folio?.audience, "board");
    assert.equal(archived.folio?.unconnected, false);
    assert.equal(archived.folio?.connections[0]?.id, taskSpace.id);
    assert.equal(archived.folio?.connections[0]?.archived, true);
    const recoverySpace = await createFolioSpace(owner, { title: "Recovery folder", parentId: library.rootSpaceId, personal: true });
    const recoveryNote = await createFolioNote(owner, { spaceId: recoverySpace.id, expectedKind: "personal" });
    await pool.query("UPDATE tasks SET deleted_at=NULL WHERE id=$1", [taskId]);
    await changeFolioConnection(owner, recoveryNote.id, taskSpace.id, true, { confirmAudience: boardConsent });
    await pool.query("UPDATE tasks SET deleted_at=now() WHERE id=$1", [taskId]);
    await changeFolioConnection(owner, recoveryNote.id, taskSpace.id, false);
    await manageFolioSpace(owner, recoverySpace.id, { remove: true });
    assert.equal((await getNote(owner, recoveryNote.id)).folio?.audience, "personal");
    await assert.rejects(getNote(admin, recoveryNote.id), hidden);
    await pool.query("UPDATE tasks SET deleted_at=NULL WHERE id=$1", [taskId]);
    assert.equal((await getNote(owner, boardNote.id)).folio?.connections[0]?.id, taskSpace.id);
    await pool.query("DELETE FROM tasks WHERE id=$1", [taskId]);
    await assert.rejects(getNote(admin, boardNote.id), hidden);
    await assert.rejects(getNote(owner, boardNote.id), hidden);
    assert.equal((await getNote(owner, mixed.id)).folio?.audience, "personal");
    assert.equal((await getBoardPrivacySettings(owner,boardId)).board.id,boardId);
    await listPersonalBoardMembers(owner,boardId);
  } finally {
    await pool.query("DELETE FROM folio_spaces WHERE created_by_user_id=ANY($1::uuid[]) OR owner_user_id=ANY($1::uuid[]) OR board_id=$2", [[owner.id,admin.id],boardId||null]);
    await pool.query("DELETE FROM notes WHERE owner_user_id=ANY($1::uuid[])",[[owner.id,admin.id]]);
    await pool.query("DELETE FROM boards WHERE owner_user_id=ANY($1::uuid[])",[[owner.id,admin.id]]);
    await pool.query("DELETE FROM users WHERE id=ANY($1::uuid[])",[[owner.id,admin.id]]);
    await pool.end();
  }
});
