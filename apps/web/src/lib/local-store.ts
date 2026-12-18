import type { Milestone, Note, Project, SyncMutation, Task } from "@talorys/shared";

type Entity = "task" | "note" | "project" | "milestone";
type EntityValue = Task | Note | Project | Milestone;

interface EntityRecord {
  key: string;
  entity: Entity;
  value: EntityValue;
}

interface CacheRecord {
  path: string;
  value: unknown;
  cached_at: string;
}

interface OutboxRecord {
  mutation_id: string;
  created_at: string;
  mutation: SyncMutation;
}

interface MetaRecord {
  key: string;
  value: unknown;
}

const DB_NAME = "talorys-local";
const DB_VERSION = 1;
const STORE_ENTITIES = "entities";
const STORE_CACHE = "api-cache";
const STORE_OUTBOX = "outbox";
const STORE_DELETED = "deleted";
const STORE_META = "meta";

let opening: Promise<IDBDatabase> | undefined;
let lastQueuedAt = 0;

export function localStoreAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

function openDatabase(): Promise<IDBDatabase> {
  if (!localStoreAvailable()) return Promise.reject(new Error("Local storage is unavailable in this browser."));
  if (opening) return opening;
  opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore(STORE_ENTITIES, { keyPath: "key" });
      db.createObjectStore(STORE_CACHE, { keyPath: "path" });
      db.createObjectStore(STORE_OUTBOX, { keyPath: "mutation_id" });
      db.createObjectStore(STORE_DELETED, { keyPath: "key" });
      db.createObjectStore(STORE_META, { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open local storage."));
    request.onblocked = () => reject(new Error("Local storage is blocked by another Talorys tab."));
  }).catch((error: unknown) => {
    opening = undefined;
    throw error;
  });
  return opening!;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Local storage request failed."));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Local storage transaction aborted."));
    transaction.onerror = () => reject(transaction.error ?? new Error("Local storage transaction failed."));
  });
}

function entityKey(entity: Entity, id: string): string {
  return `${entity}:${id}`;
}

function nextQueueTimestamp(): string {
  lastQueuedAt = Math.max(Date.now(), lastQueuedAt + 1);
  return new Date(lastQueuedAt).toISOString();
}

export async function readCachedResponse<T>(path: string): Promise<T | undefined> {
  const db = await openDatabase();
  const transaction = db.transaction(STORE_CACHE, "readonly");
  const record = await requestResult(transaction.objectStore(STORE_CACHE).get(path) as IDBRequest<CacheRecord | undefined>);
  return record?.value as T | undefined;
}

export async function cacheResponse(path: string, value: unknown): Promise<void> {
  const db = await openDatabase();
  const transaction = db.transaction(STORE_CACHE, "readwrite");
  transaction.objectStore(STORE_CACHE).put({ path, value, cached_at: new Date().toISOString() } satisfies CacheRecord);
  await transactionDone(transaction);
}

export async function getEntity<T extends EntityValue>(entity: Entity, id: string): Promise<T | undefined> {
  const db = await openDatabase();
  const transaction = db.transaction([STORE_ENTITIES, STORE_DELETED], "readonly");
  const [record, deleted] = await Promise.all([
    requestResult(transaction.objectStore(STORE_ENTITIES).get(entityKey(entity, id)) as IDBRequest<EntityRecord | undefined>),
    requestResult(transaction.objectStore(STORE_DELETED).get(entityKey(entity, id))),
  ]);
  if (deleted) return undefined;
  return record?.value as T | undefined;
}

export async function listEntities<T extends EntityValue>(entity: Entity): Promise<T[]> {
  const db = await openDatabase();
  const transaction = db.transaction([STORE_ENTITIES, STORE_DELETED], "readonly");
  const [records, deleted] = await Promise.all([
    requestResult(transaction.objectStore(STORE_ENTITIES).getAll() as IDBRequest<EntityRecord[]>),
    requestResult(transaction.objectStore(STORE_DELETED).getAll() as IDBRequest<{ key: string }[]>),
  ]);
  const hidden = new Set(deleted.map((entry) => entry.key));
  return records.filter((record) => record.entity === entity && !hidden.has(record.key)).map((record) => record.value as T);
}

export async function hasEntityState(entity: Entity): Promise<boolean> {
  const db = await openDatabase();
  const transaction = db.transaction([STORE_ENTITIES, STORE_DELETED], "readonly");
  const [records, deleted] = await Promise.all([
    requestResult(transaction.objectStore(STORE_ENTITIES).getAll() as IDBRequest<EntityRecord[]>),
    requestResult(transaction.objectStore(STORE_DELETED).getAll() as IDBRequest<{ key: string }[]>),
  ]);
  return records.some((record) => record.entity === entity) || deleted.some((record) => record.key.startsWith(`${entity}:`));
}

export async function storeEntities(entity: Entity, values: EntityValue[], replace = false): Promise<void> {
  const db = await openDatabase();
  const stores = replace ? [STORE_ENTITIES, STORE_DELETED, STORE_OUTBOX] : [STORE_ENTITIES, STORE_DELETED];
  const transaction = db.transaction(stores, "readwrite");
  const entities = transaction.objectStore(STORE_ENTITIES);
  const deleted = transaction.objectStore(STORE_DELETED);
  const write = (pendingKeys = new Set<string>()) => {
    for (const value of values) {
      const key = entityKey(entity, value.id);
      // A server snapshot must not overwrite optimistic edits that are still queued.
      if (pendingKeys.has(key)) continue;
      entities.put({ key, entity, value } satisfies EntityRecord);
      deleted.delete(key);
    }
  };
  if (replace) {
    const recordsRequest = entities.getAll() as IDBRequest<EntityRecord[]>;
    const deletedRequest = deleted.getAll() as IDBRequest<{ key: string }[]>;
    const outboxRequest = transaction.objectStore(STORE_OUTBOX).getAll() as IDBRequest<OutboxRecord[]>;
    let recordsReady = false;
    let deletedReady = false;
    let outboxReady = false;
    let written = false;
    const clearAndWrite = () => {
      if (!recordsReady || !deletedReady || !outboxReady || written) return;
      written = true;
      const prefix = `${entity}:`;
      const pendingKeys = new Set(
        outboxRequest.result
          .filter((record) => record.mutation.entity === entity)
          .map((record) => entityKey(entity, record.mutation.entity_id)),
      );
      for (const record of recordsRequest.result) {
        if (record.entity === entity && !pendingKeys.has(record.key)) entities.delete(record.key);
      }
      for (const record of deletedRequest.result) {
        if (record.key.startsWith(prefix) && !pendingKeys.has(record.key)) deleted.delete(record.key);
      }
      write(pendingKeys);
    };
    recordsRequest.onsuccess = () => {
      recordsReady = true;
      clearAndWrite();
    };
    deletedRequest.onsuccess = () => {
      deletedReady = true;
      clearAndWrite();
    };
    outboxRequest.onsuccess = () => {
      outboxReady = true;
      clearAndWrite();
    };
  } else {
    write();
  }
  await transactionDone(transaction);
}

export async function queueEntityMutation(
  entity: Entity,
  entityId: string,
  action: "upsert" | "delete",
  value?: EntityValue,
): Promise<SyncMutation> {
  const db = await openDatabase();
  const updatedAt = action === "upsert" ? value?.updated_at : new Date().toISOString();
  if (!updatedAt) throw new Error("An updated entity is required for local sync.");
  const base = {
    mutation_id: crypto.randomUUID(),
    entity_id: entityId,
    client_updated_at: updatedAt,
  };
  let mutation: SyncMutation;
  if (action === "delete") {
    if (entity === "task") mutation = { ...base, entity, action: "delete" };
    else if (entity === "note") mutation = { ...base, entity, action: "delete" };
    else if (entity === "milestone") mutation = { ...base, entity, action: "delete" };
    else mutation = { ...base, entity: "project", action: "delete" };
  } else {
    if (!value) throw new Error("An updated entity is required for local sync.");
    if (entity === "task") mutation = { ...base, entity, action, payload: taskPayload(value as Task) };
    else if (entity === "note") mutation = { ...base, entity, action, payload: notePayload(value as Note) };
    else if (entity === "milestone") mutation = { ...base, entity, action, payload: milestonePayload(value as Milestone) };
    else mutation = { ...base, entity: "project", action, payload: projectPayload(value as Project) };
  }
  const transaction = db.transaction([STORE_ENTITIES, STORE_OUTBOX, STORE_DELETED], "readwrite");
  const key = entityKey(entity, entityId);
  if (action === "upsert") {
    transaction.objectStore(STORE_ENTITIES).put({ key, entity, value: value! } satisfies EntityRecord);
    transaction.objectStore(STORE_DELETED).delete(key);
  } else {
    transaction.objectStore(STORE_ENTITIES).delete(key);
    transaction.objectStore(STORE_DELETED).put({ key });
  }
  transaction.objectStore(STORE_OUTBOX).put({ mutation_id: mutation.mutation_id, created_at: nextQueueTimestamp(), mutation } satisfies OutboxRecord);
  await transactionDone(transaction);
  return mutation;
}

function taskPayload(value: Task): Extract<SyncMutation, { entity: "task"; action: "upsert" }>["payload"] {
  return {
    title: value.title,
    description: value.description,
    status: value.status,
    priority: value.priority,
    due_at: value.due_at,
    project_id: value.project_id,
    milestone_id: value.milestone_id ?? null,
    parent_task_id: value.parent_task_id ?? null,
    estimated_minutes: value.estimated_minutes ?? null,
    completed_at: value.completed_at,
  };
}

function notePayload(value: Note): Extract<SyncMutation, { entity: "note"; action: "upsert" }>["payload"] {
  return { title: value.title, content: value.content, project_id: value.project_id };
}

function projectPayload(value: Project): Extract<SyncMutation, { entity: "project"; action: "upsert" }>["payload"] {
  return { name: value.name, description: value.description, status: value.status };
}

function milestonePayload(value: Milestone): Extract<SyncMutation, { entity: "milestone"; action: "upsert" }>["payload"] {
  return { project_id: value.project_id, name: value.name, description: value.description, status: value.status, due_at: value.due_at };
}

export async function pendingMutations(): Promise<OutboxRecord[]> {
  const db = await openDatabase();
  const transaction = db.transaction(STORE_OUTBOX, "readonly");
  const rows = await requestResult(transaction.objectStore(STORE_OUTBOX).getAll() as IDBRequest<OutboxRecord[]>);
  return rows.sort((a, b) => {
    const rank = (mutation: SyncMutation) => {
      if (mutation.entity === "project") return mutation.action === "delete" ? 9 : 0;
      if (mutation.entity === "milestone") return mutation.action === "delete" ? 8 : 1;
      if (mutation.entity === "task") {
        if (mutation.action === "delete") return 7;
        return mutation.payload.parent_task_id ? 3 : 2;
      }
      return 4;
    };
    return rank(a.mutation) - rank(b.mutation) || a.created_at.localeCompare(b.created_at);
  });
}

export async function acknowledgeMutations(mutationIds: string[]): Promise<void> {
  const db = await openDatabase();
  const transaction = db.transaction(STORE_OUTBOX, "readwrite");
  const outbox = transaction.objectStore(STORE_OUTBOX);
  for (const id of mutationIds) outbox.delete(id);
  await transactionDone(transaction);
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  const db = await openDatabase();
  const transaction = db.transaction(STORE_META, "readonly");
  const record = await requestResult(transaction.objectStore(STORE_META).get(key) as IDBRequest<MetaRecord | undefined>);
  return record?.value as T | undefined;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  const db = await openDatabase();
  const transaction = db.transaction(STORE_META, "readwrite");
  transaction.objectStore(STORE_META).put({ key, value } satisfies MetaRecord);
  await transactionDone(transaction);
}

export async function clearLocalData(): Promise<void> {
  if (!localStoreAvailable()) return;
  const db = await openDatabase();
  const transaction = db.transaction([STORE_ENTITIES, STORE_CACHE, STORE_OUTBOX, STORE_DELETED, STORE_META], "readwrite");
  for (const name of [STORE_ENTITIES, STORE_CACHE, STORE_OUTBOX, STORE_DELETED, STORE_META]) transaction.objectStore(name).clear();
  await transactionDone(transaction);
}

export type { Entity, EntityValue };
