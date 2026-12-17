import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { IActivity, IActivityFilter, IActivityStats } from '../types/index.js';
import type { PaginatedResult } from './index.js';
import type { ActivityDao } from './ActivityDao.js';
import { getSettingsPath } from '../config/index.js';
import { logger } from '../utils/logger.js';

type NewActivity = Omit<IActivity, 'id'> & { ownerId?: string };
type StoredActivity = Omit<IActivity, 'timestamp'> & { timestamp: string; ownerId?: string };

const MAX_RECORDS = 20000;

/**
 * File-mode activity store.
 *
 * MCPHub's activity log was database-only. This implementation keeps the same
 * shape in a JSON file next to mcp_settings.json so tool-call input/output
 * auditing and credential/time filtering also work in the default file mode.
 */
export class ActivityFileDaoImpl implements ActivityDao {
  private queue: Promise<unknown> = Promise.resolve();

  private getFilePath(): string {
    return path.join(path.dirname(getSettingsPath()), 'activity.json');
  }

  private load(): StoredActivity[] {
    try {
      const file = this.getFilePath();
      if (!fs.existsSync(file)) return [];
      const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as StoredActivity[]) : [];
    } catch (error) {
      logger.error('Failed to read activity log file:', error);
      return [];
    }
  }

  private save(records: StoredActivity[]): void {
    const file = this.getFilePath();
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const trimmed = records.length > MAX_RECORDS ? records.slice(records.length - MAX_RECORDS) : records;
    fs.writeFileSync(file, JSON.stringify(trimmed, null, 2), 'utf8');
  }

  private enqueue<T>(work: () => T): Promise<T> {
    const result = this.queue.then(work);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private toActivity(record: StoredActivity): IActivity {
    return { ...record, timestamp: new Date(record.timestamp) } as IActivity;
  }

  private matches(record: StoredActivity, filter?: IActivityFilter, ownerId?: string): boolean {
    if (ownerId && record.ownerId !== ownerId) return false;
    if (!filter) return true;
    if (filter.server && record.server !== filter.server) return false;
    if (filter.tool && !String(record.tool || '').toLowerCase().includes(filter.tool.toLowerCase())) {
      return false;
    }
    if (filter.status && record.status !== filter.status) return false;
    if (filter.group && record.group !== filter.group) return false;
    if (filter.username && record.username !== filter.username) return false;
    if (filter.keyId && record.keyId !== filter.keyId) return false;
    if (
      filter.keyName &&
      !String(record.keyName || '')
        .toLowerCase()
        .includes(filter.keyName.toLowerCase())
    ) {
      return false;
    }
    const ts = new Date(record.timestamp).getTime();
    if (filter.startDate && ts < filter.startDate.getTime()) return false;
    if (filter.endDate && ts > filter.endDate.getTime()) return false;
    return true;
  }

  async create(activity: NewActivity): Promise<IActivity> {
    return this.enqueue(() => {
      const records = this.load();
      const record: StoredActivity = {
        ...activity,
        id: crypto.randomUUID(),
        timestamp: activity.timestamp ? new Date(activity.timestamp).toISOString() : new Date().toISOString(),
      } as StoredActivity;
      records.push(record);
      this.save(records);
      return this.toActivity(record);
    });
  }

  async findById(id: string, ownerId?: string): Promise<IActivity | null> {
    const record = this.load().find((r) => r.id === id);
    if (!record) return null;
    if (ownerId && record.ownerId !== ownerId) return null;
    return this.toActivity(record);
  }

  async findPaginated(
    page: number,
    limit: number,
    filter?: IActivityFilter,
    ownerId?: string,
  ): Promise<PaginatedResult<IActivity>> {
    const all = this.load().filter((r) => this.matches(r, filter, ownerId));
    all.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    const total = all.length;
    const start = (page - 1) * limit;
    const data = all.slice(start, start + limit).map((r) => this.toActivity(r));
    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async getStats(filter?: IActivityFilter, ownerId?: string): Promise<IActivityStats> {
    const all = this.load().filter((r) => this.matches(r, filter, ownerId));
    const successCount = all.filter((r) => r.status === 'success').length;
    const errorCount = all.filter((r) => r.status === 'error').length;
    const totalDuration = all.reduce((sum, r) => sum + (Number(r.duration) || 0), 0);
    return {
      totalCalls: all.length,
      successCount,
      errorCount,
      avgDuration: all.length ? Math.round(totalDuration / all.length) : 0,
    };
  }

  async deleteOlderThan(date: Date): Promise<number> {
    return this.enqueue(() => {
      const cutoff = date.getTime();
      const records = this.load();
      const kept = records.filter((r) => new Date(r.timestamp).getTime() >= cutoff);
      const removed = records.length - kept.length;
      if (removed > 0) this.save(kept);
      return removed;
    });
  }

  async getDistinctServers(ownerId?: string): Promise<string[]> {
    return this.distinct((r) => r.server, ownerId);
  }

  async getDistinctTools(ownerId?: string): Promise<string[]> {
    return this.distinct((r) => r.tool, ownerId);
  }

  async getDistinctGroups(ownerId?: string): Promise<string[]> {
    return this.distinct((r) => r.group, ownerId);
  }

  async getDistinctUsernames(): Promise<string[]> {
    return this.distinct((r) => r.username);
  }

  async getDistinctKeyNames(ownerId?: string): Promise<string[]> {
    return this.distinct((r) => r.keyName, ownerId);
  }

  private distinct(pick: (r: StoredActivity) => string | undefined, ownerId?: string): string[] {
    const set = new Set<string>();
    for (const record of this.load()) {
      if (ownerId && record.ownerId !== ownerId) continue;
      const value = pick(record);
      if (value) set.add(value);
    }
    return [...set].sort();
  }
}
