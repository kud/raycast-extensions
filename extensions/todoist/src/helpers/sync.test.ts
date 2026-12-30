import assert from "node:assert/strict";
import test from "node:test";

import type { CollaboratorState, Label, Project, SyncData, SyncResourceType, Task, User } from "../api";

import {
  MENU_BAR_BASE_RESOURCE_TYPES,
  MENU_BAR_INBOX_RESOURCE_TYPES,
  SyncMeta,
  SyncResponse,
  createSyncRunner,
  getMenuBarResourceTypes,
  getSyncMetaCacheKey,
  mergeSyncResponse,
  parseSyncMeta,
  resolveSyncToken,
} from "./sync";

function makeTask(overrides: Partial<Task> & { id: string }): Task {
  return {
    user_id: "u1",
    project_id: "p1",
    content: `Task ${overrides.id}`,
    description: "",
    due: null,
    deadline: null,
    priority: 1,
    parent_id: null,
    child_order: 1,
    section_id: null,
    day_order: 0,
    collapsed: false,
    labels: [],
    filters: [],
    added_by_uid: "u1",
    assigned_by_uid: "u1",
    responsible_uid: null,
    checked: false,
    is_deleted: false,
    sync_id: null,
    completed_at: null,
    added_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeProject(overrides: Partial<Project> & { id: string }): Project {
  return {
    name: `Project ${overrides.id}`,
    color: "charcoal",
    parent_id: null,
    child_order: 1,
    collapsed: false,
    shared: false,
    is_deleted: false,
    is_archived: false,
    is_favorite: false,
    sync_id: null,
    view_style: "list",
    ...overrides,
  };
}

function makeLabel(overrides: Partial<Label> & { id: string }): Label {
  return {
    name: `label-${overrides.id}`,
    color: "blue",
    item_order: 1,
    is_deleted: false,
    is_favorite: false,
    ...overrides,
  };
}

function makeUser(overrides: Partial<User> = {}): User {
  return {
    auto_reminder: 0,
    avatar_medium: "",
    daily_goal: 5,
    full_name: "Test User",
    id: "u1",
    is_premium: true,
    time_format: 0,
    premium_status: "current_personal_plan",
    ...overrides,
  };
}

function createMemoryStore() {
  const metaMap = new Map<string, SyncMeta>();
  let cachedData: SyncData | undefined;
  let cacheWrites = 0;

  return {
    getCachedData: () => cachedData,
    setCachedData: (next: SyncData) => {
      cacheWrites += 1;
      cachedData = next;
    },
    clearCachedData: () => {
      cachedData = undefined;
    },
    getCacheWrites: () => cacheWrites,
    getMeta: (key: string) => metaMap.get(key),
    setMeta: (key: string, meta: SyncMeta) => {
      metaMap.set(key, meta);
    },
    removeMeta: (key: string) => {
      metaMap.delete(key);
    },
  };
}

test("first sync uses '*' and persists sync_token, subsequent syncs send persisted token and merge deltas", async () => {
  const store = createMemoryStore();
  const requests: { token: string; resourceTypes: SyncResourceType[] }[] = [];

  const responses: SyncResponse[] = [
    {
      sync_token: "token-1",
      full_sync: true,
      user: makeUser(),
      items: [makeTask({ id: "t1", content: "Buy milk" }), makeTask({ id: "t2", content: "Walk dog" })],
      labels: [makeLabel({ id: "l1", name: "errands" })],
      collaborators: [],
      collaborator_states: [],
    },
    {
      sync_token: "token-2",
      full_sync: false,
      items: [
        makeTask({ id: "t1", content: "Buy oat milk" }), // updated
        makeTask({ id: "t2", checked: true }), // completed -> remove
        makeTask({ id: "t3", content: "Write tests" }), // added
      ],
      labels: [makeLabel({ id: "l1", is_deleted: true }), makeLabel({ id: "l2", name: "work" })],
      collaborators: [],
      collaborator_states: [],
    },
  ];

  const runner = createSyncRunner({
    fetchSync: async (token, resourceTypes) => {
      requests.push({ token, resourceTypes });
      return responses.shift()!;
    },
    getMeta: store.getMeta,
    setMeta: store.setMeta,
    removeMeta: store.removeMeta,
  });

  // First sync: full sync with "*"
  await runner.runSync({
    cacheKey: "menu-bar-data",
    resourceTypes: MENU_BAR_BASE_RESOURCE_TYPES,
    getCachedData: store.getCachedData,
    setCachedData: store.setCachedData,
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].token, "*");
  assert.deepEqual(
    store.getCachedData()?.items.map((t) => t.id),
    ["t1", "t2"],
  );
  assert.equal(store.getMeta(getSyncMetaCacheKey("menu-bar-data"))?.syncToken, "token-1");

  // Second sync: incremental with persisted token-1
  await runner.runSync({
    cacheKey: "menu-bar-data",
    resourceTypes: MENU_BAR_BASE_RESOURCE_TYPES,
    getCachedData: store.getCachedData,
    setCachedData: store.setCachedData,
  });

  assert.equal(requests.length, 2);
  assert.equal(requests[1].token, "token-1");
  assert.deepEqual(
    store.getCachedData()?.items.map((t) => [t.id, t.content]),
    [
      ["t1", "Buy oat milk"],
      ["t3", "Write tests"],
    ],
  );
  assert.deepEqual(
    store.getCachedData()?.labels.map((l) => l.name),
    ["work"],
  );
  assert.equal(store.getCachedData()?.sync_token, "token-2");
  assert.equal(store.getMeta(getSyncMetaCacheKey("menu-bar-data"))?.syncToken, "token-2");
});

test("no-op incremental sync advances persisted token without rewriting cached data", async () => {
  const store = createMemoryStore();
  const tokensSent: string[] = [];

  const responses: SyncResponse[] = [
    {
      sync_token: "token-1",
      full_sync: true,
      user: makeUser(),
      items: [makeTask({ id: "t1" })],
      labels: [],
      collaborators: [],
      collaborator_states: [],
    },
    {
      sync_token: "token-2",
      full_sync: false,
      items: [],
      labels: [],
      collaborators: [],
      collaborator_states: [],
    },
    {
      sync_token: "token-3",
      full_sync: false,
      items: [makeTask({ id: "t2" })],
      labels: [],
      collaborators: [],
      collaborator_states: [],
    },
  ];

  const runner = createSyncRunner({
    fetchSync: async (token) => {
      tokensSent.push(token);
      return responses.shift()!;
    },
    getMeta: store.getMeta,
    setMeta: store.setMeta,
    removeMeta: store.removeMeta,
  });

  await runner.runSync({
    cacheKey: "menu-bar-data",
    resourceTypes: MENU_BAR_BASE_RESOURCE_TYPES,
    getCachedData: store.getCachedData,
    setCachedData: store.setCachedData,
  });
  assert.equal(store.getCacheWrites(), 1);

  // Tick 2: empty incremental delta -> should NOT rewrite large cachedData, MUST persist token-2
  await runner.runSync({
    cacheKey: "menu-bar-data",
    resourceTypes: MENU_BAR_BASE_RESOURCE_TYPES,
    getCachedData: store.getCachedData,
    setCachedData: store.setCachedData,
  });
  assert.equal(store.getCacheWrites(), 1);
  assert.equal(store.getMeta(getSyncMetaCacheKey("menu-bar-data"))?.syncToken, "token-2");

  // Tick 3: sends token-2 (not "*") even though cachedData.sync_token stayed at token-1
  await runner.runSync({
    cacheKey: "menu-bar-data",
    resourceTypes: MENU_BAR_BASE_RESOURCE_TYPES,
    getCachedData: store.getCachedData,
    setCachedData: store.setCachedData,
  });
  assert.deepEqual(tokensSent, ["*", "token-1", "token-2"]);
  assert.equal(store.getCacheWrites(), 2);
  assert.deepEqual(
    store.getCachedData()?.items.map((t) => t.id),
    ["t1", "t2"],
  );
});

test("falls back cleanly when server returns full_sync: true", async () => {
  const store = createMemoryStore();
  const responses: SyncResponse[] = [
    {
      sync_token: "token-1",
      full_sync: true,
      user: makeUser(),
      items: [makeTask({ id: "stale" }), makeTask({ id: "keep" })],
      labels: [],
      collaborators: [],
      collaborator_states: [],
    },
    {
      sync_token: "token-reset",
      full_sync: true,
      user: makeUser({ full_name: "Updated User" }),
      items: [makeTask({ id: "keep" }), makeTask({ id: "fresh" })],
      labels: [],
      collaborators: [],
      collaborator_states: [],
    },
  ];

  const runner = createSyncRunner({
    fetchSync: async () => responses.shift()!,
    getMeta: store.getMeta,
    setMeta: store.setMeta,
    removeMeta: store.removeMeta,
  });

  await runner.runSync({
    cacheKey: "menu-bar-data",
    resourceTypes: MENU_BAR_BASE_RESOURCE_TYPES,
    getCachedData: store.getCachedData,
    setCachedData: store.setCachedData,
  });

  await runner.runSync({
    cacheKey: "menu-bar-data",
    resourceTypes: MENU_BAR_BASE_RESOURCE_TYPES,
    getCachedData: store.getCachedData,
    setCachedData: store.setCachedData,
  });

  assert.deepEqual(
    store.getCachedData()?.items.map((t) => t.id),
    ["keep", "fresh"],
  );
  assert.equal(store.getCachedData()?.user.full_name, "Updated User");
  assert.equal(store.getMeta(getSyncMetaCacheKey("menu-bar-data"))?.syncToken, "token-reset");
});

test("retries once with '*' when incremental sync fails with HTTP 400 invalid sync token", async () => {
  const store = createMemoryStore();
  const tokensSent: string[] = [];

  // Seed initial sync state
  const runner = createSyncRunner({
    fetchSync: async (token) => {
      tokensSent.push(token);
      if (tokensSent.length === 1) {
        return {
          sync_token: "token-1",
          full_sync: true,
          user: makeUser(),
          items: [makeTask({ id: "t1" })],
          labels: [],
          collaborators: [],
          collaborator_states: [],
        };
      }
      if (token === "token-1") {
        const err = new Error("Invalid sync_token") as Error & { response?: { status: number } };
        err.response = { status: 400 };
        throw err;
      }
      return {
        sync_token: "token-recovered",
        full_sync: true,
        user: makeUser(),
        items: [makeTask({ id: "t1" }), makeTask({ id: "t2" })],
        labels: [],
        collaborators: [],
        collaborator_states: [],
      };
    },
    getMeta: store.getMeta,
    setMeta: store.setMeta,
    removeMeta: store.removeMeta,
  });

  await runner.runSync({
    cacheKey: "menu-bar-data",
    resourceTypes: MENU_BAR_BASE_RESOURCE_TYPES,
    getCachedData: store.getCachedData,
    setCachedData: store.setCachedData,
  });

  await runner.runSync({
    cacheKey: "menu-bar-data",
    resourceTypes: MENU_BAR_BASE_RESOURCE_TYPES,
    getCachedData: store.getCachedData,
    setCachedData: store.setCachedData,
  });

  assert.deepEqual(tokensSent, ["*", "token-1", "*"]);
  assert.equal(store.getMeta(getSyncMetaCacheKey("menu-bar-data"))?.syncToken, "token-recovered");
  assert.deepEqual(
    store.getCachedData()?.items.map((t) => t.id),
    ["t1", "t2"],
  );
});

test("does not retry with '*' on non-token errors such as 500 or network failure", async () => {
  const store = createMemoryStore();
  const tokensSent: string[] = [];

  const runner = createSyncRunner({
    fetchSync: async (token) => {
      tokensSent.push(token);
      if (tokensSent.length === 1) {
        return {
          sync_token: "token-1",
          full_sync: true,
          user: makeUser(),
          items: [makeTask({ id: "t1" })],
          labels: [],
          collaborators: [],
          collaborator_states: [],
        };
      }
      const err = new Error("Server unavailable") as Error & { response?: { status: number } };
      err.response = { status: 503 };
      throw err;
    },
    getMeta: store.getMeta,
    setMeta: store.setMeta,
    removeMeta: store.removeMeta,
  });

  await runner.runSync({
    cacheKey: "menu-bar-data",
    resourceTypes: MENU_BAR_BASE_RESOURCE_TYPES,
    getCachedData: store.getCachedData,
    setCachedData: store.setCachedData,
  });

  await assert.rejects(
    () =>
      runner.runSync({
        cacheKey: "menu-bar-data",
        resourceTypes: MENU_BAR_BASE_RESOURCE_TYPES,
        getCachedData: store.getCachedData,
        setCachedData: store.setCachedData,
      }),
    /Server unavailable/,
  );

  assert.deepEqual(tokensSent, ["*", "token-1"]);
  assert.equal(store.getMeta(getSyncMetaCacheKey("menu-bar-data"))?.syncToken, "token-1");
});

test("deduplicates concurrent sync calls on the same tick (e.g. StrictMode double-mount)", async () => {
  const store = createMemoryStore();
  let fetchCount = 0;
  let resolveFetch: ((value: SyncResponse) => void) | undefined;

  const runner = createSyncRunner({
    fetchSync: () => {
      fetchCount += 1;
      return new Promise<SyncResponse>((resolve) => {
        resolveFetch = resolve;
      });
    },
    getMeta: store.getMeta,
    setMeta: store.setMeta,
    removeMeta: store.removeMeta,
  });

  // Two simultaneous triggers on the same tick
  const p1 = runner.runSync({
    cacheKey: "menu-bar-data",
    resourceTypes: MENU_BAR_BASE_RESOURCE_TYPES,
    getCachedData: store.getCachedData,
    setCachedData: store.setCachedData,
  });
  const p2 = runner.runSync({
    cacheKey: "menu-bar-data",
    resourceTypes: MENU_BAR_BASE_RESOURCE_TYPES,
    getCachedData: store.getCachedData,
    setCachedData: store.setCachedData,
  });

  assert.equal(fetchCount, 1);

  resolveFetch!({
    sync_token: "token-1",
    full_sync: true,
    user: makeUser(),
    items: [makeTask({ id: "t1" })],
    labels: [],
    collaborators: [],
    collaborator_states: [],
  });

  await Promise.all([p1, p2]);

  assert.equal(fetchCount, 1);
  assert.equal(store.getCacheWrites(), 1);

  // Next tick after completion starts a fresh incremental sync
  const p3 = runner.runSync({
    cacheKey: "menu-bar-data",
    resourceTypes: MENU_BAR_BASE_RESOURCE_TYPES,
    getCachedData: store.getCachedData,
    setCachedData: store.setCachedData,
  });
  assert.equal(fetchCount, 2);

  resolveFetch!({
    sync_token: "token-2",
    full_sync: false,
    items: [],
    labels: [],
    collaborators: [],
    collaborator_states: [],
  });
  await p3;

  assert.equal(store.getCacheWrites(), 1);
  assert.equal(store.getMeta(getSyncMetaCacheKey("menu-bar-data"))?.syncToken, "token-2");
});

test("resolveSyncToken falls back to '*' on cache miss, expanded resourceTypes, or external cache reset", () => {
  const cached: SyncData = {
    sync_token: "token-1",
    user: makeUser(),
    items: [],
    projects: [],
    sections: [],
    labels: [],
    filters: [],
    notes: [],
    reminders: [],
    collaborators: [],
    collaborator_states: [],
    locations: [],
  };
  const meta: SyncMeta = {
    syncToken: "token-2",
    baseSyncToken: "token-1",
    resourceTypes: ["collaborators", "items", "labels", "user"],
  };

  // Valid incremental reuse
  assert.equal(resolveSyncToken(cached, meta, MENU_BAR_BASE_RESOURCE_TYPES), "token-2");

  // Cache evicted -> must do full sync
  assert.equal(resolveSyncToken(undefined, meta, MENU_BAR_BASE_RESOURCE_TYPES), "*");

  // View switched to inbox -> adds "projects" not covered by meta -> must do full sync
  assert.equal(resolveSyncToken(cached, meta, MENU_BAR_INBOX_RESOURCE_TYPES), "*");

  // External cache overwrite changed cached.sync_token -> must do full sync
  assert.equal(resolveSyncToken({ ...cached, sync_token: "token-external" }, meta, MENU_BAR_BASE_RESOURCE_TYPES), "*");
});

test("mergeSyncResponse handles project archive/delete and collaborator_states deltas", () => {
  const initial = mergeSyncResponse(
    undefined,
    {
      sync_token: "t1",
      full_sync: true,
      user: makeUser(),
      projects: [makeProject({ id: "p1", inbox_project: true }), makeProject({ id: "p2" })],
      collaborators: [{ id: "c1", email: "a@b.com", full_name: "Alice", timezone: "UTC" }],
      collaborator_states: [{ project_id: "p2", user_id: "c1", state: "active", is_deleted: false }],
      items: [],
      labels: [],
    },
    "*",
  );

  const delta = mergeSyncResponse(
    initial.data,
    {
      sync_token: "t2",
      full_sync: false,
      projects: [makeProject({ id: "p2", is_archived: true })],
      collaborator_states: [
        { project_id: "p2", user_id: "c1", state: "active", is_deleted: true } as CollaboratorState,
      ],
    },
    "t1",
  );

  assert.equal(delta.changed, true);
  assert.deepEqual(
    delta.data.projects.map((p) => p.id),
    ["p1"],
  );
  assert.deepEqual(delta.data.collaborator_states, []);
});

test("getMenuBarResourceTypes omits projects outside inbox view and returns stable references", () => {
  assert.equal(getMenuBarResourceTypes("upcoming"), MENU_BAR_BASE_RESOURCE_TYPES);
  assert.equal(getMenuBarResourceTypes("today"), MENU_BAR_BASE_RESOURCE_TYPES);
  assert.equal(getMenuBarResourceTypes("filter"), MENU_BAR_BASE_RESOURCE_TYPES);
  assert.equal(getMenuBarResourceTypes("inbox"), MENU_BAR_INBOX_RESOURCE_TYPES);
  assert.equal(MENU_BAR_BASE_RESOURCE_TYPES.includes("projects"), false);
  assert.equal(MENU_BAR_INBOX_RESOURCE_TYPES.includes("projects"), true);
});

test("parseSyncMeta safely handles invalid or missing JSON", () => {
  assert.equal(parseSyncMeta(undefined), undefined);
  assert.equal(parseSyncMeta("not-json"), undefined);
  assert.equal(parseSyncMeta(JSON.stringify({ syncToken: "", resourceTypes: [] })), undefined);
  assert.deepEqual(
    parseSyncMeta(JSON.stringify({ syncToken: "abc", baseSyncToken: "abc", resourceTypes: ["items"] })),
    {
      syncToken: "abc",
      baseSyncToken: "abc",
      resourceTypes: ["items"],
    },
  );
});
