import type {
  Collaborator,
  CollaboratorState,
  Comment,
  Filter,
  Label,
  Project,
  Reminder,
  Section,
  SyncData,
  SyncResourceType,
  Task,
} from "../api";

export const DEFAULT_SYNC_RESOURCE_TYPES: readonly SyncResourceType[] = [
  "user",
  "projects",
  "items",
  "sections",
  "labels",
  "filters",
  "collaborators",
  "reminders",
  "locations",
  "notes",
];

export const MENU_BAR_BASE_RESOURCE_TYPES: SyncResourceType[] = ["user", "items", "labels", "collaborators"];
export const MENU_BAR_INBOX_RESOURCE_TYPES: SyncResourceType[] = [
  "user",
  "projects",
  "items",
  "labels",
  "collaborators",
];

export function getMenuBarResourceTypes(view?: string): SyncResourceType[] {
  return view === "inbox" ? MENU_BAR_INBOX_RESOURCE_TYPES : MENU_BAR_BASE_RESOURCE_TYPES;
}

export const EMPTY_SYNC_DATA_FIELDS: Pick<
  SyncData,
  | "collaborators"
  | "collaborator_states"
  | "filters"
  | "items"
  | "labels"
  | "locations"
  | "notes"
  | "projects"
  | "reminders"
  | "sections"
> = {
  collaborators: [],
  collaborator_states: [],
  filters: [],
  items: [],
  labels: [],
  locations: [],
  notes: [],
  projects: [],
  reminders: [],
  sections: [],
};

export type SyncMeta = {
  syncToken: string;
  baseSyncToken?: string;
  resourceTypes: SyncResourceType[];
};

export type SyncResponse = Partial<SyncData> & {
  sync_token: string;
  full_sync?: boolean;
};

export function getSyncMetaCacheKey(cacheKey: string): string {
  return `${cacheKey}:sync-meta`;
}

export function normalizeResourceTypes(resourceTypes?: readonly SyncResourceType[]): SyncResourceType[] {
  const list = resourceTypes && resourceTypes.length > 0 ? resourceTypes : DEFAULT_SYNC_RESOURCE_TYPES;
  return [...new Set(list)].sort();
}

export function parseSyncMeta(raw: string | undefined): SyncMeta | undefined {
  if (!raw) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<SyncMeta>;
    if (
      typeof parsed?.syncToken === "string" &&
      parsed.syncToken.length > 0 &&
      Array.isArray(parsed.resourceTypes) &&
      parsed.resourceTypes.every((item) => typeof item === "string")
    ) {
      return {
        syncToken: parsed.syncToken,
        baseSyncToken: typeof parsed.baseSyncToken === "string" ? parsed.baseSyncToken : undefined,
        resourceTypes: parsed.resourceTypes as SyncResourceType[],
      };
    }
  } catch {
    return undefined;
  }

  return undefined;
}

export function resolveSyncToken(
  cachedData: SyncData | undefined,
  meta: SyncMeta | undefined,
  requestedResourceTypes: readonly SyncResourceType[],
): string {
  if (!cachedData || !meta || !meta.syncToken || meta.syncToken === "*") {
    return "*";
  }

  if (meta.baseSyncToken && cachedData.sync_token && cachedData.sync_token !== meta.baseSyncToken) {
    return "*";
  }

  const covered = new Set(meta.resourceTypes);
  for (const resourceType of requestedResourceTypes) {
    if (!covered.has(resourceType)) {
      return "*";
    }
  }

  return meta.syncToken;
}

function mergeByKey<T>(
  prev: T[],
  incoming: T[] | undefined,
  getKey: (item: T) => string,
  isRemoved: (item: T) => boolean,
): { next: T[]; changed: boolean } {
  if (!incoming || incoming.length === 0) {
    return { next: prev, changed: false };
  }

  const byKey = new Map<string, T>();
  for (const item of prev) {
    byKey.set(getKey(item), item);
  }

  let changed = false;
  for (const item of incoming) {
    const key = getKey(item);
    if (isRemoved(item)) {
      if (byKey.delete(key)) {
        changed = true;
      }
    } else {
      byKey.set(key, item);
      changed = true;
    }
  }

  return changed ? { next: [...byKey.values()], changed: true } : { next: prev, changed: false };
}

function filterActive<T>(items: T[] | undefined, isRemoved: (item: T) => boolean): T[] {
  if (!items || items.length === 0) {
    return [];
  }
  return items.filter((item) => !isRemoved(item));
}

const isTaskRemoved = (item: Task) => Boolean(item.is_deleted || item.checked);
const isProjectRemoved = (project: Project) => Boolean(project.is_deleted || project.is_archived);
const isSectionRemoved = (section: Section) => Boolean(section.is_deleted || section.is_archived);
const isLabelRemoved = (label: Label) => Boolean(label.is_deleted);
const isFilterRemoved = (filter: Filter) => Boolean(filter.is_deleted);
const isNoteRemoved = (note: Comment) => Boolean(note.is_deleted);
const isReminderRemoved = (reminder: Reminder) => Boolean(reminder.is_deleted);
const isCollaboratorStateRemoved = (state: CollaboratorState) => Boolean(state.is_deleted);
const neverRemoved = () => false;

const getId = <T extends { id: string }>(item: T) => item.id;
const getCollaboratorStateKey = (state: CollaboratorState) => `${state.project_id}:${state.user_id}`;
const getLocationKey = (loc: [string, string, string]) => `${loc[0]}\0${loc[1]}\0${loc[2]}`;

export function mergeSyncResponse(
  prev: SyncData | undefined,
  response: SyncResponse,
  sentToken: string,
): { data: SyncData; changed: boolean } {
  const isFullSync = !prev || sentToken === "*" || response.full_sync === true;

  if (isFullSync) {
    const nextData: SyncData = {
      ...EMPTY_SYNC_DATA_FIELDS,
      sync_token: response.sync_token,
      user: response.user ?? (prev?.user as SyncData["user"]),
      items: filterActive(response.items, isTaskRemoved),
      projects: filterActive(response.projects, isProjectRemoved),
      sections: filterActive(response.sections, isSectionRemoved),
      labels: filterActive(response.labels, isLabelRemoved),
      filters: filterActive(response.filters, isFilterRemoved),
      notes: filterActive(response.notes, isNoteRemoved),
      reminders: filterActive(response.reminders, isReminderRemoved),
      collaborators: response.collaborators ? [...response.collaborators] : [],
      collaborator_states: filterActive(response.collaborator_states, isCollaboratorStateRemoved),
      locations: response.locations ? [...response.locations] : [],
    };
    return { data: nextData, changed: true };
  }

  const items = mergeByKey(prev.items ?? [], response.items, getId, isTaskRemoved);
  const projects = mergeByKey(prev.projects ?? [], response.projects, getId, isProjectRemoved);
  const sections = mergeByKey(prev.sections ?? [], response.sections, getId, isSectionRemoved);
  const labels = mergeByKey(prev.labels ?? [], response.labels, getId, isLabelRemoved);
  const filters = mergeByKey(prev.filters ?? [], response.filters, getId, isFilterRemoved);
  const notes = mergeByKey(prev.notes ?? [], response.notes, getId, isNoteRemoved);
  const reminders = mergeByKey(prev.reminders ?? [], response.reminders, getId, isReminderRemoved);
  const collaborators = mergeByKey<Collaborator>(prev.collaborators ?? [], response.collaborators, getId, neverRemoved);
  const collaboratorStates = mergeByKey(
    prev.collaborator_states ?? [],
    response.collaborator_states,
    getCollaboratorStateKey,
    isCollaboratorStateRemoved,
  );
  const locations = mergeByKey(prev.locations ?? [], response.locations, getLocationKey, neverRemoved);
  const userChanged = response.user !== undefined;

  const changed =
    userChanged ||
    items.changed ||
    projects.changed ||
    sections.changed ||
    labels.changed ||
    filters.changed ||
    notes.changed ||
    reminders.changed ||
    collaborators.changed ||
    collaboratorStates.changed ||
    locations.changed;

  if (!changed) {
    return { data: prev, changed: false };
  }

  const nextData: SyncData = {
    ...prev,
    sync_token: response.sync_token,
    user: userChanged ? (response.user as SyncData["user"]) : prev.user,
    items: items.next,
    projects: projects.next,
    sections: sections.next,
    labels: labels.next,
    filters: filters.next,
    notes: notes.next,
    reminders: reminders.next,
    collaborators: collaborators.next,
    collaborator_states: collaboratorStates.next,
    locations: locations.next,
  };

  return { data: nextData, changed: true };
}

export function isInvalidSyncTokenError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }

  const axiosStatus = (error as { response?: { status?: number } }).response?.status;
  if (axiosStatus === 400) {
    return true;
  }

  const syncError = error as { name?: string; tag?: string };
  return syncError.name === "SyncError" && syncError.tag === "INVALID_SYNC_TOKEN";
}

function sameResourceTypes(a: readonly SyncResourceType[] | undefined, b: readonly SyncResourceType[]): boolean {
  if (!a || a.length !== b.length) {
    return false;
  }
  return a.every((value, index) => value === b[index]);
}

export type SyncRunnerDeps = {
  fetchSync: (syncToken: string, resourceTypes: SyncResourceType[]) => Promise<SyncResponse>;
  getMeta: (metaKey: string) => SyncMeta | undefined;
  setMeta: (metaKey: string, meta: SyncMeta) => void;
  removeMeta: (metaKey: string) => void;
  onBeforeWrite?: (info: { items?: number }) => void;
  onAfterWrite?: () => void;
};

export type RunSyncParams = {
  cacheKey: string;
  resourceTypes?: readonly SyncResourceType[];
  getCachedData: () => SyncData | undefined;
  setCachedData: (next: SyncData) => void;
};

export function createSyncRunner(deps: SyncRunnerDeps) {
  const inFlight = new Map<string, Promise<void>>();

  function runSync({ cacheKey, resourceTypes, getCachedData, setCachedData }: RunSyncParams): Promise<void> {
    const normalizedTypes = normalizeResourceTypes(resourceTypes);
    const dedupeKey = `${cacheKey}|${normalizedTypes.join(",")}`;
    const existing = inFlight.get(dedupeKey);
    if (existing) {
      return existing;
    }

    const promise = (async () => {
      const metaKey = getSyncMetaCacheKey(cacheKey);
      const currentMeta = deps.getMeta(metaKey);
      let tokenToSend = resolveSyncToken(getCachedData(), currentMeta, normalizedTypes);
      let response: SyncResponse;

      try {
        response = await deps.fetchSync(tokenToSend, normalizedTypes);
      } catch (error) {
        if (tokenToSend !== "*" && isInvalidSyncTokenError(error)) {
          deps.removeMeta(metaKey);
          tokenToSend = "*";
          response = await deps.fetchSync("*", normalizedTypes);
        } else {
          throw error;
        }
      }

      const latestCached = getCachedData();
      const { data: mergedData, changed } = mergeSyncResponse(latestCached, response, tokenToSend);

      if (changed) {
        deps.onBeforeWrite?.({ items: mergedData.items?.length });
        setCachedData(mergedData);
        deps.onAfterWrite?.();
      }

      if (response.sync_token && response.sync_token !== "*") {
        const nextBaseSyncToken = changed
          ? response.sync_token
          : (currentMeta?.baseSyncToken ?? latestCached?.sync_token);
        const metaChanged =
          currentMeta?.syncToken !== response.sync_token ||
          currentMeta?.baseSyncToken !== nextBaseSyncToken ||
          !sameResourceTypes(currentMeta?.resourceTypes, normalizedTypes);

        if (metaChanged) {
          deps.setMeta(metaKey, {
            syncToken: response.sync_token,
            baseSyncToken: nextBaseSyncToken,
            resourceTypes: normalizedTypes,
          });
        }
      }
    })().finally(() => {
      inFlight.delete(dedupeKey);
    });

    inFlight.set(dedupeKey, promise);
    return promise;
  }

  return {
    runSync,
    clearInFlight: () => inFlight.clear(),
  };
}
