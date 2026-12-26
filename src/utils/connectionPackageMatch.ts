import { v4 as uuidv4 } from 'uuid'
import { CollectionBackup } from './connectionBackup'
import { ConnectionPackage, PackageConnection, getPackageConnectionKey } from './connectionPackage'
import { getCollectionId } from './idGenerator'

export type ImportMode = 'append-all' | 'append-selected' | 'overwrite'

export type MatchReason = 'id' | 'name' | 'host-port-clientId' | null

export type PreviewAction = 'add' | 'overwrite' | 'skip' | 'blocked'

export type PreviewWarning =
  | 'missing-certificate'
  | 'certificate-not-embedded'
  | 'duplicate-name'
  | 'active-connection'
  | 'redacted-secrets'
  | 'existing-connection'

export interface LocalConnectionSnapshot {
  id: string
  name: string
  host: string
  port: number
  clientId: string
  parentId: string | null
  orderId?: number
  subscriptionCount?: number
}

export interface LocalSnapshot {
  connections: LocalConnectionSnapshot[]
  collectionIds: string[]
  activeConnectionIds?: string[]
}

export interface LocalIndex {
  byId: Map<string, LocalConnectionSnapshot>
  byName: Map<string, LocalConnectionSnapshot>
  byHostPortClientId: Map<string, LocalConnectionSnapshot>
  takenIds: Set<string>
  takenNames: Set<string>
  activeIds: Set<string>
}

export interface ImportPreviewRow {
  sourceId: string
  targetId?: string
  name: string
  resolvedName: string
  host: string
  port: number
  clientId: string
  subscriptionCount: number
  parentId: string | null
  action: PreviewAction
  matchReason: MatchReason
  warnings: PreviewWarning[]
  selected: boolean
}

const makeEndpointClientKey = (host: string, port: number, clientId: string): string => `${host}:${port}\0${clientId}`

export const buildLocalIndex = (snapshot: LocalSnapshot): LocalIndex => {
  const byId = new Map<string, LocalConnectionSnapshot>()
  const byName = new Map<string, LocalConnectionSnapshot>()
  const byHostPortClientId = new Map<string, LocalConnectionSnapshot>()
  const takenIds = new Set<string>(snapshot.collectionIds)
  const takenNames = new Set<string>()
  const activeIds = new Set<string>(snapshot.activeConnectionIds ?? [])

  for (const conn of snapshot.connections) {
    byId.set(conn.id, conn)
    takenIds.add(conn.id)
    takenNames.add(conn.name)
    if (!byName.has(conn.name)) {
      byName.set(conn.name, conn)
    }
    if (conn.clientId) {
      const endpointKey = makeEndpointClientKey(conn.host, conn.port, conn.clientId)
      if (!byHostPortClientId.has(endpointKey)) {
        byHostPortClientId.set(endpointKey, conn)
      }
    }
  }

  return {
    byId,
    byName,
    byHostPortClientId,
    takenIds,
    takenNames,
    activeIds,
  }
}

/** Matches an incoming connection against local state: id -> name -> host:port+clientId. */
export const resolveMatch = (
  record: Pick<PackageConnection, 'id' | 'name' | 'host' | 'port' | 'clientId'>,
  index: LocalIndex,
): { target: LocalConnectionSnapshot; reason: Exclude<MatchReason, null> } | null => {
  if (record.id && index.byId.has(record.id)) {
    return { target: index.byId.get(record.id)!, reason: 'id' }
  }
  if (record.name && index.byName.has(record.name)) {
    return { target: index.byName.get(record.name)!, reason: 'name' }
  }
  if (record.clientId) {
    const endpointKey = makeEndpointClientKey(record.host, record.port, record.clientId)
    const match = index.byHostPortClientId.get(endpointKey)
    if (match) {
      return { target: match, reason: 'host-port-clientId' }
    }
  }
  return null
}

/** Returns `name` if unused, otherwise `name (2)`, `name (3)`, ... */
export const makeUniqueName = (name: string, takenNames: Set<string>): string => {
  if (!takenNames.has(name)) {
    return name
  }
  let suffix = 2
  while (takenNames.has(`${name} (${suffix})`)) {
    suffix++
  }
  return `${name} (${suffix})`
}

export interface RemapIdsOptions {
  regenerateAllConnectionIds?: boolean
  stripChildIds?: boolean
  idGenerator?: () => string
  collectionIdGenerator?: () => string
}

export interface RemapIdsResult {
  collections: CollectionBackup[]
  connections: PackageConnection[]
  collectionIdMap: Map<string, string>
  connectionIdMap: Map<string, string>
}

const nextUniqueId = (taken: Set<string>, generator: () => string): string => {
  let candidate = generator()
  while (taken.has(candidate)) {
    candidate = generator()
  }
  return candidate
}

/**
 * Remaps conflicting collection and connection IDs, keeping every parentId reference consistent.
 * Also strips subscription/will IDs by default to prevent cross-connection child ID conflicts.
 */
export const remapIds = (
  collections: CollectionBackup[],
  connections: PackageConnection[],
  takenIds: Set<string>,
  options: RemapIdsOptions = {},
): RemapIdsResult => {
  const idGenerator = options.idGenerator ?? uuidv4
  const collectionIdGenerator = options.collectionIdGenerator ?? getCollectionId
  const stripChildIds = options.stripChildIds !== false
  const usedIds = new Set<string>(takenIds)
  const collectionIdMap = new Map<string, string>()
  const connectionIdMap = new Map<string, string>()

  const remappedCollections: CollectionBackup[] = collections.map((col) => {
    const needsNewId = usedIds.has(col.id)
    const nextId = needsNewId ? nextUniqueId(usedIds, collectionIdGenerator) : col.id
    usedIds.add(nextId)
    collectionIdMap.set(col.id, nextId)
    return {
      ...col,
      id: nextId,
    }
  })

  for (const col of remappedCollections) {
    col.parentId = col.parentId ? (collectionIdMap.get(col.parentId) ?? null) : null
  }

  const remappedConnections: PackageConnection[] = connections.map((conn, index) => {
    const sourceKey = getPackageConnectionKey(conn, index)
    const needsNewId = options.regenerateAllConnectionIds === true || !conn.id || usedIds.has(conn.id)
    const nextId = needsNewId ? nextUniqueId(usedIds, idGenerator) : conn.id!
    usedIds.add(nextId)
    connectionIdMap.set(sourceKey, nextId)

    const nextParentId = conn.parentId ? (collectionIdMap.get(conn.parentId) ?? null) : null
    const nextSubscriptions = stripChildIds
      ? (conn.subscriptions ?? []).map((sub) => {
          const { id: _id, ...subRest } = sub
          return subRest
        })
      : (conn.subscriptions ?? []).map((sub) => ({ ...sub }))

    const nextWill = conn.will ? { ...conn.will } : undefined
    if (stripChildIds && nextWill && 'id' in nextWill) {
      delete nextWill.id
    }

    return {
      ...conn,
      id: nextId,
      parentId: nextParentId,
      subscriptions: nextSubscriptions,
      will: nextWill,
    }
  })

  return {
    collections: remappedCollections,
    connections: remappedConnections,
    collectionIdMap,
    connectionIdMap,
  }
}

/** Collects every ancestor collection ID needed by the selected connections (cycle-safe). */
export const collectAncestorCollectionIds = (
  collections: CollectionBackup[],
  connections: Array<Pick<PackageConnection, 'parentId'>>,
): Set<string> => {
  const byId = new Map(collections.map((col) => [col.id, col]))
  const needed = new Set<string>()
  for (const conn of connections) {
    let cursor = conn.parentId ?? null
    while (cursor && !needed.has(cursor)) {
      const col = byId.get(cursor)
      if (!col) break
      needed.add(cursor)
      cursor = col.parentId ?? null
    }
  }
  return needed
}

const getCertificateWarnings = (conn: PackageConnection, pkg: ConnectionPackage): PreviewWarning[] => {
  const warnings: PreviewWarning[] = []
  if (conn.certType !== 'self') {
    return warnings
  }
  const certs = conn.certificates
  if (!pkg.options.includesCertificates || !certs) {
    warnings.push('certificate-not-embedded')
    return warnings
  }
  const entries = [certs.ca, certs.cert, certs.key]
  if (entries.some((entry) => entry?.missing === true)) {
    warnings.push('missing-certificate')
    return warnings
  }
  const needsContent = [
    { path: conn.ca, entry: certs.ca },
    { path: conn.cert, entry: certs.cert },
    { path: conn.key, entry: certs.key },
  ]
  if (needsContent.some(({ path, entry }) => Boolean(path) && (!entry || entry.content === null))) {
    warnings.push('certificate-not-embedded')
  }
  return warnings
}

/** Builds the read-only preview table for all three import modes. */
export const planImport = (
  pkg: ConnectionPackage,
  snapshot: LocalSnapshot,
  mode: ImportMode,
  selectedIds?: string[],
): ImportPreviewRow[] => {
  const index = buildLocalIndex(snapshot)
  const workingNames = new Set(index.takenNames)
  const claimedTargets = new Set<string>()
  const selectionSet = selectedIds ? new Set(selectedIds) : undefined

  return pkg.connections.map((conn, idx) => {
    const sourceId = getPackageConnectionKey(conn, idx)
    const isSelected = selectionSet ? selectionSet.has(sourceId) : true
    const warnings: PreviewWarning[] = []

    if (!pkg.options.includesSecrets) {
      warnings.push('redacted-secrets')
    }
    warnings.push(...getCertificateWarnings(conn, pkg))

    if (!isSelected) {
      if (mode === 'overwrite') {
        // Keep match metadata for skipped rows without claiming the target for selected rows.
        const matched = resolveMatch(conn, index)
        if (matched) {
          warnings.push('existing-connection')
          return {
            sourceId,
            targetId: matched.target.id,
            name: conn.name,
            resolvedName: conn.name,
            host: conn.host,
            port: conn.port,
            clientId: conn.clientId,
            subscriptionCount: conn.subscriptions?.length ?? 0,
            parentId: conn.parentId ?? null,
            action: 'skip',
            matchReason: matched.reason,
            warnings,
            selected: false,
          }
        }
      }
      return {
        sourceId,
        name: conn.name,
        resolvedName: conn.name,
        host: conn.host,
        port: conn.port,
        clientId: conn.clientId,
        subscriptionCount: conn.subscriptions?.length ?? 0,
        parentId: conn.parentId ?? null,
        action: 'skip',
        matchReason: null,
        warnings,
        selected: false,
      }
    }

    if (mode === 'overwrite') {
      const matched = resolveMatch(conn, index)
      if (matched && !claimedTargets.has(matched.target.id)) {
        claimedTargets.add(matched.target.id)
        if (index.activeIds.has(matched.target.id)) {
          warnings.push('active-connection')
          return {
            sourceId,
            targetId: matched.target.id,
            name: conn.name,
            resolvedName: conn.name,
            host: conn.host,
            port: conn.port,
            clientId: conn.clientId,
            subscriptionCount: conn.subscriptions?.length ?? 0,
            parentId: conn.parentId ?? null,
            action: 'blocked',
            matchReason: matched.reason,
            warnings,
            selected: true,
          }
        }
        warnings.push('existing-connection')
        return {
          sourceId,
          targetId: matched.target.id,
          name: conn.name,
          resolvedName: conn.name,
          host: conn.host,
          port: conn.port,
          clientId: conn.clientId,
          subscriptionCount: conn.subscriptions?.length ?? 0,
          parentId: conn.parentId ?? null,
          action: 'overwrite',
          matchReason: matched.reason,
          warnings,
          selected: true,
        }
      }
    }

    const resolvedName = makeUniqueName(conn.name, workingNames)
    if (resolvedName !== conn.name) {
      warnings.push('duplicate-name')
    }
    workingNames.add(resolvedName)

    return {
      sourceId,
      name: conn.name,
      resolvedName,
      host: conn.host,
      port: conn.port,
      clientId: conn.clientId,
      subscriptionCount: conn.subscriptions?.length ?? 0,
      parentId: conn.parentId ?? null,
      action: 'add',
      matchReason: null,
      warnings,
      selected: true,
    }
  })
}
