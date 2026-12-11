import type {
  EngineAggregate,
  GroupAggregate,
  GroupStorageAdapter,
  StableId,
  StorageAdapter,
  StorageSaveOptions,
} from '@character-state-engine/contracts';
import { deepClone, stableId } from './utils.js';

export class RevisionConflictError extends Error {
  constructor(
    readonly expectedRevision: number,
    readonly actualRevision: number | undefined,
  ) {
    super(`Expected revision ${expectedRevision}, found ${actualRevision ?? 'no stored snapshot'}.`);
    this.name = 'RevisionConflictError';
  }
}

export class InMemoryStorage implements StorageAdapter, GroupStorageAdapter {
  readonly #values = new Map<StableId, EngineAggregate>();
  readonly #backups = new Map<StableId, EngineAggregate>();
  readonly #groups = new Map<StableId, GroupAggregate>();

  async load(instanceId: StableId): Promise<EngineAggregate | null> {
    const value = this.#values.get(instanceId);
    return value ? deepClone(value) : null;
  }

  async save(aggregate: EngineAggregate, { expectedRevision }: StorageSaveOptions = {}): Promise<void> {
    const actualRevision = this.#values.get(aggregate.instance_id)?.head.revision;
    if (expectedRevision !== undefined && expectedRevision !== actualRevision) {
      throw new RevisionConflictError(expectedRevision, actualRevision);
    }
    this.#values.set(aggregate.instance_id, deepClone(aggregate));
  }

  async saveBackup(instanceId: StableId, aggregate: EngineAggregate): Promise<void> {
    this.#backups.set(instanceId, deepClone(aggregate));
  }

  async saveVerifiedBackup(
    instanceId: StableId,
    aggregate: EngineAggregate,
  ): Promise<StableId> {
    const backupId = stableId(
      'pre_restore_backup',
      `${instanceId}:${aggregate.head.revision}:${aggregate.head.state_hash}`,
    );
    this.#backups.set(backupId, deepClone(aggregate));
    return backupId;
  }

  async loadBackup(backupId: StableId): Promise<EngineAggregate | null> {
    const backup = this.#backups.get(backupId);
    return backup ? deepClone(backup) : null;
  }

  async remove(instanceId: StableId): Promise<void> {
    this.#values.delete(instanceId);
  }

  async list(): Promise<StableId[]> {
    return [...this.#values.keys()];
  }

  async clear(): Promise<void> {
    this.#values.clear();
    this.#backups.clear();
    this.#groups.clear();
  }

  async saveGroup(aggregate: GroupAggregate): Promise<void> {
    this.#groups.set(aggregate.group_binding_id, deepClone(aggregate));
  }

  async loadGroup(groupBindingId: StableId): Promise<GroupAggregate | null> {
    const value = this.#groups.get(groupBindingId);
    return value ? deepClone(value) : null;
  }

  async listGroups(): Promise<StableId[]> {
    return [...this.#groups.keys()];
  }

  async removeGroup(groupBindingId: StableId): Promise<void> {
    this.#groups.delete(groupBindingId);
  }

  async findGroupByChat(
    boundChatId: StableId,
  ): Promise<GroupAggregate | null> {
    for (const value of this.#groups.values()) {
      if (value.bound_chat_id === boundChatId) {
        return deepClone(value);
      }
    }
    return null;
  }
}
