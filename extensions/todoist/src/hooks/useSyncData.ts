import { Cache } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useRef } from "react";

import { SyncData, SyncResourceType, setSyncToken, sync_token, syncWithToken } from "../api";
import { heap } from "../helpers/heap-debug";
import {
  DEFAULT_SYNC_RESOURCE_TYPES,
  createSyncRunner,
  getSyncMetaCacheKey,
  normalizeResourceTypes,
  parseSyncMeta,
} from "../helpers/sync";

import useCachedData from "./useCachedData";

const syncMetaCache = new Cache();

const syncRunner = createSyncRunner({
  fetchSync: (token, resourceTypes) => syncWithToken(token, resourceTypes),
  getMeta: (metaKey) => parseSyncMeta(syncMetaCache.get(metaKey)),
  setMeta: (metaKey, meta) => {
    syncMetaCache.set(metaKey, JSON.stringify(meta));
  },
  removeMeta: (metaKey) => {
    syncMetaCache.remove(metaKey);
  },
  onBeforeWrite: (info) => heap("cache:before-write", info),
  onAfterWrite: () => heap("cache:after-write"),
});

export function recordFullSyncMeta(
  cacheKey = "data",
  syncToken?: string,
  resourceTypes: readonly SyncResourceType[] = DEFAULT_SYNC_RESOURCE_TYPES,
) {
  if (!syncToken || syncToken === "*") {
    return;
  }

  syncMetaCache.set(
    getSyncMetaCacheKey(cacheKey),
    JSON.stringify({
      syncToken,
      baseSyncToken: syncToken,
      resourceTypes: normalizeResourceTypes(resourceTypes),
    }),
  );
}

export default function useSyncData(shouldSync = true, resourceTypes?: SyncResourceType[], cacheKey = "data") {
  const [cachedData, setCachedData] = useCachedData(cacheKey);
  const latestCachedDataRef = useRef<SyncData | undefined>(cachedData);
  latestCachedDataRef.current = cachedData;

  if (sync_token === "*") {
    const persistedToken = parseSyncMeta(syncMetaCache.get(getSyncMetaCacheKey(cacheKey)))?.syncToken;
    if (persistedToken && persistedToken !== "*") {
      setSyncToken(persistedToken);
    }
  }

  const rest = usePromise(
    async (types?: SyncResourceType[], key = "data") => {
      await syncRunner.runSync({
        cacheKey: key,
        resourceTypes: types,
        getCachedData: () => latestCachedDataRef.current,
        setCachedData,
      });
    },
    [resourceTypes, cacheKey],
    {
      execute: shouldSync,
      failureToastOptions: { title: "Unable to get Todoist data" },
    },
  );

  return { ...rest, data: cachedData, setData: setCachedData };
}
