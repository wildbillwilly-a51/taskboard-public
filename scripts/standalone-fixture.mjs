import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";

const [mode, address, fixturePath] = process.argv.slice(2);
assert.ok(["seed", "verify"].includes(mode) && fixturePath, "Provide seed|verify, address, and fixture path.");
const base = new URL(address);
assert.ok(base.protocol === "http:" && base.hostname === "127.0.0.1" && base.port,
  "Use the disposable loopback Compose app.");
const password = process.env.TASKBOARD_CHECK_PASSWORD;
assert.ok(password && password.length >= 24, "Set a generated fixture password.");

const admin = "release-check-admin";
const outsider = "release-check-outsider";
const viewer = "release-check-viewer";
const title = "Release check task";
const note = "Release check working note";
const folioTitles = {
  root: "Release check root Folio note",
  personal: "Release check Personal Folio note",
  task: "Release check task Folio note",
};
const filename = "release-check.png";
const bytes = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9KsAAAAASUVORK5CYII=",
  "base64",
);

const health = await json("/api/health");
const hasFolioGrants = health.schemaLevel >= "0026_folio_document_grants";
assert.equal(health.schemaReady, true, "The required database schema must be ready.");
assert.equal(health.schemaLevel, health.requiredSchemaLevel, "All required migrations must be applied.");

let fixture;
let adminName = admin;
if (mode === "seed") {
  assert.equal((await json("/api/auth/setup")).required, true, "First-run setup must be available.");
  if (process.env.TASKBOARD_CHECK_FIRST_RUN === "true") {
    const claims = [
      { username: admin, displayName: "Release Check Admin", password },
      { username: admin + "-alternate", displayName: "Alternate Setup", password },
    ];
    const responses = await Promise.all(claims.map(data => request("/api/auth/setup", {
      data, expected: [200, 409],
    })));
    assert.deepEqual(responses.map(response => response.status).sort(), [200, 409],
      "Exactly one first-run claim may succeed.");
    const winner = responses.findIndex(response => response.status === 200);
    adminName = claims[winner].username;
    assert.ok(responses[winner].headers.getSetCookie().length, "The winning claim must receive a session.");
    assert.equal(responses[1 - winner].headers.getSetCookie().length, 0, "The losing claim must stay signed out.");
    await Promise.all(responses.map(response => response.body?.cancel()));
    console.log("Verified the one-time admin claim and session boundary.");
  } else {
    await json("/api/auth/setup", { data: { username: admin, displayName: "Release Check Admin", password } });
  }
  assert.equal((await json("/api/auth/setup")).required, false, "Setup must record the administrator.");
  const cookie = await signIn(adminName);
  await json("/api/admin/users", {
    cookie,
    data: { username: outsider, email: "release-check@example.test", displayName: "Release Check Outsider", password },
  });
  const { user: viewerAccount } = await json("/api/admin/users", {
    cookie,
    data: { username: viewer, email: "release-viewer@example.test", displayName: "Release Check Viewer", password },
  });
  const { team } = await json("/api/teams", { cookie, data: { name: "Release Check Team" } });
  await json("/api/teams/" + team.id + "/members", {
    cookie, data: { userId: viewerAccount.id, role: "member" },
  });
  const { board: { boardId } } = await json("/api/teams/" + team.id + "/boards", {
    cookie,
    data: { title: "Release Check Board", teamMemberDefaultAccess: "viewer" },
  });
  assert.ok(boardId, "Team board creation must return a board ID.");
  const boardPath = "/api/board?boardId=" + boardId;
  const { board: detail } = await json(boardPath, { cookie });
  const { taskId } = await json("/api/tasks", {
    cookie,
    data: { boardId, bucketId: detail.buckets[0].id, title },
  });
  const taskPath = "/api/tasks/" + taskId;
  await json(taskPath + "/notes", { cookie, data: { boardId, body: note } });
  const form = new FormData();
  form.set("boardId", boardId);
  form.set("files", new Blob([bytes], { type: "image/png" }), filename);
  const uploaded = await json(taskPath + "/attachments", { cookie, form });
  const file = findTask(uploaded.board, taskId).attachments.find((item) => item.originalName === filename);
  assert.ok(file?.id, "The upload must appear on the task.");
  const { rootSpaceId } = await json("/api/folio", { cookie });
  const { id: taskSpaceId } = await json("/api/folio?action=taskTarget&taskId=" + taskId, { cookie });
  const folio = {};
  for (const [kind, title] of Object.entries(folioTitles)) {
    const { note } = await json("/api/folio", {
      cookie,
      data: { action: "createNote", title, ...(kind === "personal" ? { personalSpaceId: rootSpaceId } : {}) },
    });
    folio[kind] = note.id;
    if (kind === "task") {
      await json("/api/folio", { cookie, data: {
        action: "connect", noteId: note.id, spaceId: taskSpaceId, add: true, expectedKind: "task",
      } });
    }
  }
  if (!hasFolioGrants) {
    const { note: legacy } = await json("/api/folio", { cookie, data: {
      action: "createNote", title: "Release check previously unplaced",
    } });
    for (const add of [true, false]) {
      await json("/api/folio", { cookie, data: {
        action: "connect", noteId: legacy.id, spaceId: taskSpaceId, add, expectedKind: "task",
      } });
    }
    folio.previouslyUnplaced = legacy.id;
  }
  fixture = { boardId, taskId, fileId: file.id, schemaLevel: health.schemaLevel, adminName, taskSpaceId, folio };
  await writeFile(fixturePath, JSON.stringify(fixture), { mode: 0o600 });
} else {
  fixture = JSON.parse(await readFile(fixturePath, "utf8"));
  adminName = fixture.adminName ?? admin;
}

const cookie = await signIn(adminName);
const boardPath = "/api/board?boardId=" + fixture.boardId;
const { board } = await json(boardPath, { cookie });
assert.equal(board.id, fixture.boardId, "The same board must remain accessible.");
const task = findTask(board, fixture.taskId);
assert.equal(task.title, title);
assert.ok(task.notes.some((item) => item.body === note), "The working note must remain intact.");
const attachmentPath = "/api/tasks/" + fixture.taskId + "/attachments/" + fixture.fileId
  + "?boardId=" + fixture.boardId;
const downloaded = await request(attachmentPath, { cookie });
assert.match(downloaded.headers.get("content-disposition") ?? "", /^attachment;/);
assert.ok(bytes.equals(Buffer.from(await downloaded.arrayBuffer())), "Attachment bytes must match.");
const inline = await request(attachmentPath + "&disposition=inline", { cookie });
assert.match(inline.headers.get("content-disposition") ?? "", /^inline;/);
assert.equal(inline.headers.get("content-type"), "image/png");
assert.ok(bytes.equals(Buffer.from(await inline.arrayBuffer())), "Preview bytes must match.");

const outsiderCookie = await signIn(outsider);
const viewerCookie = await signIn(viewer);
for (const path of [boardPath, attachmentPath]) {
  const denied = await request(path, { cookie: outsiderCookie, expected: [403, 404] });
  await denied.body?.cancel();
}
for (const [kind, title] of Object.entries(folioTitles)) {
  const path = "/api/notes/" + fixture.folio[kind];
  assert.equal((await json(path, { cookie })).note.title, title);
  const visibleToOutsider = kind === "root" || (kind === "task" && !hasFolioGrants);
  const result = await request(path, { cookie: outsiderCookie, expected: visibleToOutsider ? [200] : [404] });
  await result.body?.cancel();
}
if (fixture.folio.previouslyUnplaced) {
  const { note } = await json("/api/notes/" + fixture.folio.previouslyUnplaced, { cookie: outsiderCookie });
  assert.equal(note.title, "Release check previously unplaced");
  assert.ok(note.folio.unconnected);
  assert.equal(note.folio.audience, "public");
}
const { note: viewerTaskNote } = await json("/api/notes/" + fixture.folio.task, { cookie: viewerCookie });
assert.equal(viewerTaskNote.title, folioTitles.task);
if (hasFolioGrants) {
  assert.equal(viewerTaskNote.folio.audience, "board");
  assert.equal(viewerTaskNote.canEdit, false);
  const { note: detached } = await json("/api/folio", { cookie, data: {
    action: "createNote", title: "Release check removed placement", spaceId: fixture.taskSpaceId, expectedKind: "task",
  } });
  const { note } = await json("/api/folio", { cookie, data: {
    action: "connect", noteId: detached.id, spaceId: fixture.taskSpaceId, add: false, expectedKind: "task",
  } });
  assert.equal(note.folio.audience, "personal");
  assert.equal(note.folio.unconnected, true);
  const denied = await request("/api/notes/" + detached.id, { cookie: outsiderCookie, expected: [404] });
  await denied.body?.cancel();
}
console.log("Verified Folio root, Personal, task and board-member access at schema " + health.schemaLevel + ".");
console.log("Verified local sign-in, team isolation, task, working note, and attachment at schema "
  + health.schemaLevel + " (fixture schema " + fixture.schemaLevel + ").");

async function request(path, { cookie, data, form, expected } = {}) {
  const headers = { Origin: base.origin };
  if (cookie) headers.Cookie = cookie;
  if (data) headers["Content-Type"] = "application/json";
  const method = data || form ? "POST" : "GET";
  const response = await fetch(new URL(path, base), {
    method,
    headers,
    body: data ? JSON.stringify(data) : form,
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  assert.ok(expected ? expected.includes(response.status) : response.ok,
    method + " " + path + " returned HTTP " + response.status);
  return response;
}

async function json(path, options) {
  return (await request(path, options)).json();
}

async function signIn(username) {
  const response = await request("/api/auth/login", { data: { username, password } });
  const cookie = response.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ");
  assert.ok(cookie.length, "Sign-in must return a session cookie.");
  await response.body?.cancel();
  return cookie;
}

function findTask(board, id) {
  const task = board.buckets.flatMap((bucket) => bucket.tasks).find((item) => item.id === id);
  assert.ok(task, "The release check task must exist on the board.");
  return task;
}
