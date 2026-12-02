import { Request, Response } from 'express';
import { ApiResponse } from '../types/index.js';
import {
  getMarketServers,
  getMarketServerByName,
  getMarketCategories,
  getMarketTags,
  searchMarketServers,
  filterMarketServersByCategory,
  filterMarketServersByTag,
} from '../services/marketService.js';

const OFFICIAL_REGISTRY_URL = 'https://registry.modelcontextprotocol.io/v0.1';
const REGISTRY_SLUG = /^[a-z\d][a-z\d._-]{0,127}$/i;
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_PAGES = 3;
const FETCH_LIMIT = 100;

interface OfficialPackage {
  registryType?: string;
  identifier?: string;
  version?: string;
  transport?: { type?: string };
  environmentVariables?: {
    name?: string;
    description?: string;
    isRequired?: boolean;
  }[];
}

interface OfficialServer {
  name?: string;
  title?: string;
  description?: string;
  version?: string;
  websiteUrl?: string;
  remotes?: { type?: string; url?: string }[];
  packages?: OfficialPackage[];
}

interface OfficialEntry {
  server: OfficialServer;
  _meta?: Record<string, unknown>;
}

interface CatalogServer {
  author: string;
  name: string;
  displayName: string;
  description: string;
  transports: string[];
  categories: string[];
  tags: string[];
  github: { stars: number };
  toolCount?: number;
}

interface CatalogDetail extends CatalogServer {
  installations: Record<string, unknown>;
  arguments: Record<string, { description: string; required?: boolean }>;
  readme?: string | null;
  websiteUrl?: string;
  officialUrl?: string;
  officialMetadata?: { version: string; status: string; publishedAt?: string; updatedAt?: string };
  tools?: { name: string; description?: string; inputSchema?: Record<string, unknown> }[];
}

let catalogCache: { at: number; servers: CatalogServer[] } | null = null;

/** Official names are `namespace/name`; split them for the dashboard's author/name model. */
function splitName(fullName: string): { author: string; name: string } {
  const index = fullName.indexOf('/');
  if (index <= 0) return { author: 'official', name: fullName };
  return { author: fullName.slice(0, index), name: fullName.slice(index + 1) };
}

function transportsOf(server: OfficialServer): string[] {
  const transports = new Set<string>();
  for (const remote of server.remotes ?? []) {
    const type = (remote.type ?? '').toLowerCase();
    transports.add(type.includes('sse') ? 'sse' : 'http');
  }
  for (const pkg of server.packages ?? []) {
    const type = (pkg.transport?.type ?? 'stdio').toLowerCase();
    transports.add(type.includes('sse') ? 'sse' : type.includes('http') ? 'http' : 'stdio');
  }
  return Array.from(transports);
}

function officialMetadata(entry: OfficialEntry) {
  const meta = (entry._meta?.['io.modelcontextprotocol.registry/official'] ?? {}) as Record<string, unknown>;
  const version = entry.server.version ?? String(meta.version ?? '');
  return {
    version,
    status: String(meta.status ?? 'active'),
    publishedAt: meta.publishedAt ? String(meta.publishedAt) : undefined,
    updatedAt: meta.updatedAt ? String(meta.updatedAt) : undefined,
  };
}

function mapServer(entry: OfficialEntry): CatalogServer {
  const fullName = entry.server.name ?? 'unknown/unknown';
  const { author, name } = splitName(fullName);
  return {
    author,
    name,
    displayName: entry.server.title || fullName,
    description: entry.server.description ?? '',
    transports: transportsOf(entry.server),
    categories: [],
    tags: [],
    github: { stars: 0 },
  };
}

function mapDetail(entry: OfficialEntry): CatalogDetail {
  const base = mapServer(entry);
  const installations: Record<string, unknown> = {};
  const args: Record<string, { description: string; required?: boolean }> = {};

  for (const remote of entry.server.remotes ?? []) {
    if (remote.url) installations.http = { type: 'http', url: remote.url };
  }

  for (const pkg of entry.server.packages ?? []) {
    const identifier = pkg.identifier ?? '';
    const version = pkg.version ? `@${pkg.version}` : '';
    const registryType = (pkg.registryType ?? '').toLowerCase();
    if (!identifier) continue;
    if (registryType === 'npm') {
      installations.npm = { type: 'npm', command: 'npx', args: ['-y', `${identifier}${version}`] };
    } else if (registryType === 'pypi') {
      installations.uvx = { type: 'uvx', command: 'uvx', args: [identifier] };
    } else if (registryType === 'oci') {
      installations.docker = {
        type: 'docker',
        command: 'docker',
        args: ['run', '-i', '--rm', identifier],
      };
    }
    for (const variable of pkg.environmentVariables ?? []) {
      if (!variable.name) continue;
      args[variable.name] = {
        description: variable.description ?? '',
        required: variable.isRequired === true,
      };
    }
  }

  return {
    ...base,
    installations,
    arguments: args,
    websiteUrl: entry.server.websiteUrl,
    officialUrl: `https://registry.modelcontextprotocol.io/v0.1/servers/${encodeURIComponent(
      entry.server.name ?? '',
    )}`,
    officialMetadata: officialMetadata(entry),
    tools: [],
  };
}

async function fetchOfficial(path: string): Promise<unknown> {
  const response = await fetch(`${OFFICIAL_REGISTRY_URL}${path}`, {
    headers: { Accept: 'application/json, application/problem+json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const error = new Error(`Registry response ${response.status}`) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return response.json();
}

/** Load a bounded snapshot of the official registry and cache it briefly. */
async function loadCatalog(): Promise<CatalogServer[]> {
  if (catalogCache && Date.now() - catalogCache.at < CACHE_TTL_MS) return catalogCache.servers;

  const servers: CatalogServer[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const params = new URLSearchParams({ limit: String(FETCH_LIMIT) });
    if (cursor) params.set('cursor', cursor);
    const payload = (await fetchOfficial(`/servers?${params.toString()}`)) as {
      servers?: OfficialEntry[];
      metadata?: { nextCursor?: string };
    };
    for (const entry of payload.servers ?? []) {
      if (!entry?.server?.name) continue;
      // The official registry lists every published version; keep the latest only.
      const official = (entry._meta?.['io.modelcontextprotocol.registry/official'] ?? {}) as Record<
        string,
        unknown
      >;
      if (official.isLatest === false) continue;
      servers.push(mapServer(entry));
    }
    cursor = payload.metadata?.nextCursor;
    if (!cursor) break;
  }

  catalogCache = { at: Date.now(), servers };
  return servers;
}

// Dashboard market catalog, backed by the official MCP Registry.
export const getHostedMarketCatalog = async (req: Request, res: Response): Promise<void> => {
  const { author, name } = req.params;
  const isDetail = author !== undefined || name !== undefined;
  if (isDetail && ![author, name].every((slug) => REGISTRY_SLUG.test(slug ?? ''))) {
    res.status(400).json({ success: false, message: 'Invalid Registry server identity' });
    return;
  }

  try {
    // Detail page: fetch the latest published version of one server.
    if (isDetail) {
      const encoded = encodeURIComponent(`${author}/${name}`);
      const payload = (await fetchOfficial(`/servers/${encoded}/versions/latest`)) as
        | OfficialEntry
        | { server?: OfficialEntry };
      const entry: OfficialEntry | undefined =
        'server' in payload && (payload as OfficialEntry).server?.name
          ? (payload as OfficialEntry)
          : (payload as { server?: OfficialEntry }).server;
      if (!entry?.server) {
        res.json({ success: false, message: 'Registry server not found' });
        return;
      }
      res.json({ success: true, data: mapDetail(entry) });
      return;
    }

    const servers = await loadCatalog();

    // Featured placements
    if (/\/featured\/?$/i.test(req.path)) {
      res.json({ success: true, data: servers.slice(0, 12).map((server) => ({ server })) });
      return;
    }

    // The official registry has no category taxonomy; expose an empty list.
    if (/\/categories\/?$/i.test(req.path)) {
      res.json({ success: true, data: [] });
      return;
    }

    // Paginated, searchable server list.
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const transport = typeof req.query.transport === 'string' ? req.query.transport.trim().toLowerCase() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim().toLowerCase() : '';
    const page = Math.max(1, parseInt(String(req.query.page ?? '1'), 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(String(req.query.pageSize ?? '12'), 10) || 12));

    let filtered = servers;
    if (q) {
      filtered = filtered.filter((server) =>
        [server.name, server.displayName, server.description].some((value) =>
          value?.toLowerCase().includes(q),
        ),
      );
    }
    if (transport) {
      filtered = filtered.filter((server) =>
        server.transports.some((item) => item === transport),
      );
    }
    if (category) {
      filtered = filtered.filter((server) => server.categories.includes(category));
    }

    const total = filtered.length;
    const items = filtered.slice((page - 1) * pageSize, page * pageSize);
    res.json({ success: true, data: { items, total, page, pageSize } });
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 404) {
      res.status(404).json({ success: false, message: 'Registry server not found' });
      return;
    }
    res.status(502).json({ success: false, message: 'MCPHub Registry unavailable' });
  }
};

// Get all market servers
export const getAllMarketServers = (_: Request, res: Response): void => {
  try {
    const marketServers = Object.values(getMarketServers());
    const response: ApiResponse = {
      success: true,
      data: marketServers,
    };
    res.json(response);
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to get market servers information',
    });
  }
};

// Get a specific market server by name
export const getMarketServer = (req: Request, res: Response): void => {
  try {
    const { name } = req.params;
    if (!name) {
      res.status(400).json({
        success: false,
        message: 'Server name is required',
      });
      return;
    }

    const server = getMarketServerByName(name);
    if (!server) {
      res.status(404).json({
        success: false,
        message: 'Market server not found',
      });
      return;
    }

    const response: ApiResponse = {
      success: true,
      data: server,
    };
    res.json(response);
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to get market server information',
    });
  }
};

// Get all market categories
export const getAllMarketCategories = (_: Request, res: Response): void => {
  try {
    const categories = getMarketCategories();
    const response: ApiResponse = {
      success: true,
      data: categories,
    };
    res.json(response);
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to get market categories',
    });
  }
};

// Get all market tags
export const getAllMarketTags = (_: Request, res: Response): void => {
  try {
    const tags = getMarketTags();
    const response: ApiResponse = {
      success: true,
      data: tags,
    };
    res.json(response);
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to get market tags',
    });
  }
};

// Search market servers
export const searchMarketServersByQuery = (req: Request, res: Response): void => {
  try {
    const { query } = req.query;
    const searchQuery = typeof query === 'string' ? query : '';

    const servers = searchMarketServers(searchQuery);
    const response: ApiResponse = {
      success: true,
      data: servers,
    };
    res.json(response);
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to search market servers',
    });
  }
};

// Filter market servers by category
export const getMarketServersByCategory = (req: Request, res: Response): void => {
  try {
    const { category } = req.params;

    const servers = filterMarketServersByCategory(category);
    const response: ApiResponse = {
      success: true,
      data: servers,
    };
    res.json(response);
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to filter market servers by category',
    });
  }
};

// Filter market servers by tag
export const getMarketServersByTag = (req: Request, res: Response): void => {
  try {
    const { tag } = req.params;

    const servers = filterMarketServersByTag(tag);
    const response: ApiResponse = {
      success: true,
      data: servers,
    };
    res.json(response);
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to filter market servers by tag',
    });
  }
};
