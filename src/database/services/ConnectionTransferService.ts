import fs from 'fs'
import os from 'os'
import path from 'path'
import { Service } from 'typedi'
import { InjectRepository } from 'typeorm-typedi-extensions'
import { EntityManager, Repository } from 'typeorm'
import { v4 as uuidv4 } from 'uuid'
import ConnectionEntity from '@/database/models/ConnectionEntity'
import CollectionEntity from '@/database/models/CollectionEntity'
import SubscriptionEntity from '@/database/models/SubscriptionEntity'
import WillEntity from '@/database/models/WillEntity'
import MessageEntity from '@/database/models/MessageEntity'
import TopicNodeEntity from '@/database/models/TopicNodeEntity'
import ConnectionService from './ConnectionService'
import SubscriptionService from './SubscriptionService'
import TopicNodeService from './TopicNodeService'
import MessageService from './MessageService'
import { getUnifiedAppDataPath } from '@/main/appDataPath'
import time from '@/utils/time'
import { getClientId, getCollectionId, getSubscriptionId } from '@/utils/idGenerator'
import { CollectionBackup } from '@/utils/connectionBackup'
import {
  ConnectionPackage,
  ExportPackageOptions,
  PackageCertificateEntry,
  PackageCertificates,
  PackageConnection,
  buildPackage,
  decodeBinary,
  decodePackageBinaryFields,
  getPackageConnectionKey,
  validatePackage,
} from '@/utils/connectionPackage'
import {
  ImportMode,
  ImportPreviewRow,
  LocalSnapshot,
  buildLocalIndex,
  collectAncestorCollectionIds,
  makeUniqueName,
  planImport,
  remapIds,
  resolveMatch,
} from '@/utils/connectionPackageMatch'

export interface PreviewImportOptions {
  selectedIds?: string[]
  activeConnectionIds?: string[]
}

export interface ImportPlan {
  mode: ImportMode
  selectedIds?: string[]
  /** Pairs approved by the dialog. Recheck against the transaction snapshot. */
  confirmedOverwrites?: Array<{ sourceId: string; targetId: string }>
  regenerateClientId?: boolean
  clearMessages?: boolean
  activeConnectionIds?: string[]
}

export interface ImportResult {
  added: number
  overwritten: number
  skipped: number
  addedIds: string[]
  overwrittenIds: string[]
  warnings: string[]
}

interface CertFileRollback {
  filePath: string
  previousContent: Buffer | null
  previousMode?: number
}

const CERT_FIELDS = ['ca', 'cert', 'key'] as const
type CertField = (typeof CERT_FIELDS)[number]

const binaryToUtf8 = (value: unknown, fieldName: string): string | null | undefined => {
  if (value === null) return null
  if (value === undefined) return undefined
  const decoded = decodeBinary(value, fieldName)
  return decoded ? decoded.toString('utf8') : null
}

const sanitizeCertFileName = (fileName: string, field: CertField): string => {
  const base = path.basename(fileName.replace(/\\/g, '/')).replace(/[\x00-\x1f<>:"|?*]/g, '_')
  if (!base || base === '.' || base === '..') {
    return `${field}.pem`
  }
  return base
}

const getManagedCertsRoot = (): string => {
  try {
    return path.join(getUnifiedAppDataPath('MQTTX'), 'certs')
  } catch {
    const home = process.env.HOME || os.homedir()
    return path.join(home, '.mqttx', 'certs')
  }
}

const hasAnyPushProp = (entity: ConnectionEntity): boolean =>
  entity.pushPropsPayloadFormatIndicator !== null && entity.pushPropsPayloadFormatIndicator !== undefined
    ? true
    : entity.pushPropsMessageExpiryInterval !== null && entity.pushPropsMessageExpiryInterval !== undefined
      ? true
      : entity.pushPropsTopicAlias !== null && entity.pushPropsTopicAlias !== undefined
        ? true
        : entity.pushPropsResponseTopic !== null && entity.pushPropsResponseTopic !== undefined
          ? true
          : entity.pushPropsCorrelationData !== null && entity.pushPropsCorrelationData !== undefined
            ? true
            : entity.pushPropsUserProperties !== null && entity.pushPropsUserProperties !== undefined
              ? true
              : entity.pushPropsSubscriptionIdentifier !== null && entity.pushPropsSubscriptionIdentifier !== undefined
                ? true
                : entity.pushPropsContentType !== null && entity.pushPropsContentType !== undefined

const safeParseUserProperties = (raw: string | null | undefined): PushPropertiesModel['userProperties'] => {
  if (!raw) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

@Service()
export default class ConnectionTransferService {
  constructor(
    // @ts-ignore - InjectRepository decorator typing from typeorm-typedi-extensions
    @InjectRepository(ConnectionEntity)
    private connectionRepository: Repository<ConnectionEntity>,
    // @ts-ignore - InjectRepository decorator typing from typeorm-typedi-extensions
    @InjectRepository(CollectionEntity)
    private collectionRepository: Repository<CollectionEntity>,
  ) {}

  /** Builds a JSON-safe ConnectionPackage without reading messages into memory. */
  public async buildConnectionPackage(
    connectionIds?: string[],
    options: ExportPackageOptions = {},
  ): Promise<ConnectionPackage> {
    const includeSecrets = options.includeSecrets !== false
    const includeCertificates = options.includeCertificates !== false
    const includeDrafts = options.includeDrafts !== false

    const query = this.connectionRepository
      .createQueryBuilder('cn')
      .leftJoinAndSelect('cn.subscriptions', 'sub')
      .leftJoinAndSelect('cn.will', 'will')

    if (includeDrafts) {
      query.addSelect('cn.pushMessage')
    }
    if (connectionIds !== undefined) {
      if (connectionIds.length === 0) {
        return buildPackage({
          collections: [],
          connections: [],
          options: { includeSecrets, includeCertificates, includeDrafts },
        })
      }
      query.where('cn.id IN (:...ids)', { ids: connectionIds })
    }

    const entities = await query.getMany()
    const collections = await this.loadCollectionsForConnections(entities, connectionIds === undefined)

    const connections: PackageConnection[] = entities.map((entity) => {
      const model = ConnectionService.entityToModel(entity)
      const { messages: _messages, ...rest } = model
      const pkgConn: PackageConnection = {
        ...rest,
        password: rest.password ?? null,
        unreadMessageCount: 0,
        isCollection: false,
        subscriptions: rest.subscriptions ?? [],
      }

      if (includeDrafts) {
        if (entity.pushMessage) {
          pkgConn.publishDraft = entity.pushMessage
        }
        if (hasAnyPushProp(entity)) {
          pkgConn.publishProperties = {
            payloadFormatIndicator: entity.pushPropsPayloadFormatIndicator,
            messageExpiryInterval: entity.pushPropsMessageExpiryInterval,
            topicAlias: entity.pushPropsTopicAlias,
            responseTopic: entity.pushPropsResponseTopic,
            correlationData: entity.pushPropsCorrelationData,
            userProperties: safeParseUserProperties(entity.pushPropsUserProperties),
            subscriptionIdentifier: entity.pushPropsSubscriptionIdentifier,
            contentType: entity.pushPropsContentType,
          }
        }
      }

      if (includeCertificates && this.hasCertificatePath(entity)) {
        pkgConn.certificates = this.readCertificatesForEntity(entity, includeSecrets)
      }

      return pkgConn
    })

    return buildPackage({
      collections,
      connections,
      options: { includeSecrets, includeCertificates, includeDrafts },
    })
  }

  /** Read-only dry run that resolves actions, match reasons, and risk warnings. */
  public async previewImport(
    pkg: ConnectionPackage,
    mode: ImportMode,
    options: PreviewImportOptions = {},
  ): Promise<ImportPreviewRow[]> {
    const validated = this.normalizeIncomingPackage(pkg)
    const snapshot = await this.loadLocalSnapshot(options.activeConnectionIds ?? [])
    return planImport(validated, snapshot, mode, options.selectedIds)
  }

  /**
   * Imports a ConnectionPackage inside a single SQLite transaction.
   * Note: `progress` stays at argument position 2 to match CALLBACK_POSITIONS in both bridge halves.
   */
  public async importPackage(
    pkg: ConnectionPackage,
    plan: ImportPlan,
    progress?: (value: number) => void,
  ): Promise<ImportResult> {
    const validated = this.normalizeIncomingPackage(pkg)
    const mode: ImportMode = plan?.mode ?? 'append-all'
    const regenerateClientId = plan?.regenerateClientId !== false
    const clearMessages = plan?.clearMessages === true
    const activeIds = new Set(plan?.activeConnectionIds ?? [])
    const selectionSet = plan?.selectedIds ? new Set(plan.selectedIds) : undefined

    const selectedEntries = validated.connections
      .map((conn, index) => ({ conn, key: getPackageConnectionKey(conn, index) }))
      .filter(({ key }) => !selectionSet || selectionSet.has(key))

    if (selectedEntries.length === 0) {
      progress?.(1)
      return {
        added: 0,
        overwritten: 0,
        skipped: validated.connections.length,
        addedIds: [],
        overwrittenIds: [],
        warnings: [],
      }
    }

    const neededCollectionIds = collectAncestorCollectionIds(
      validated.collections,
      selectedEntries.map(({ conn }) => conn),
    )
    const selectedCollections = validated.collections.filter((col) => neededCollectionIds.has(col.id))

    const rollbackFiles: CertFileRollback[] = []
    const addedIds: string[] = []
    const overwrittenIds: string[] = []
    const warnings: string[] = []

    const totalSteps =
      selectedCollections.length +
      selectedEntries.reduce((sum, item) => sum + 1 + (item.conn.subscriptions?.length ?? 0), 0)
    let completedSteps = 0
    const advance = (count = 1) => {
      completedSteps += count
      if (totalSteps > 0) {
        progress?.(Math.min(1, completedSteps / totalSteps))
      }
    }

    try {
      await this.connectionRepository.manager.transaction(async (manager) => {
        const snapshot = await this.loadLocalSnapshot(plan?.activeConnectionIds ?? [], manager)
        if (mode === 'overwrite' && plan.confirmedOverwrites) {
          const expected = plan.confirmedOverwrites
          const actual = planImport(validated, snapshot, mode, plan.selectedIds).filter(
            (row) => row.action === 'overwrite',
          )
          if (
            actual.length !== expected.length ||
            actual.some((row, i) => row.sourceId !== expected[i].sourceId || row.targetId !== expected[i].targetId)
          ) {
            throw new Error('Import targets changed. Refresh the preview and confirm again.')
          }
        }
        const index = buildLocalIndex(snapshot)
        const collectionRepo = manager.getRepository(CollectionEntity)
        const connectionRepo = manager.getRepository(ConnectionEntity)
        const willRepo = manager.getRepository(WillEntity)
        const subscriptionRepo = manager.getRepository(SubscriptionEntity)
        const messageRepo = manager.getRepository(MessageEntity)
        const subscriptionService = new SubscriptionService(subscriptionRepo)
        const topicNodeService = new TopicNodeService(
          manager.getTreeRepository(TopicNodeEntity),
          connectionRepo,
          new MessageService(messageRepo, connectionRepo),
        )

        const localCollectionIds = new Set(snapshot.collectionIds)
        const localConnectionIds = new Set(snapshot.connections.map((c) => c.id))
        const collectionIdMap = new Map<string, string>()

        if (mode === 'overwrite') {
          // Reuse existing local collections by ID; regenerate only when a local connection owns that ID.
          const takenForCollections = new Set<string>(localConnectionIds)
          for (const col of selectedCollections) {
            if (localCollectionIds.has(col.id)) {
              collectionIdMap.set(col.id, col.id)
              continue
            }
            let nextId = col.id
            if (takenForCollections.has(nextId)) {
              nextId = this.generateUniqueId(takenForCollections, getCollectionId)
            }
            takenForCollections.add(nextId)
            localCollectionIds.add(nextId)
            collectionIdMap.set(col.id, nextId)
            const parentId = col.parentId ? (collectionIdMap.get(col.parentId) ?? null) : null
            await collectionRepo.save({
              id: nextId,
              name: col.name,
              orderId: col.orderId,
              isCollection: true,
              parent: parentId ? { id: parentId } : null,
            })
            advance()
          }
        } else {
          const remapped = remapIds(selectedCollections, [], index.takenIds, {
            stripChildIds: true,
          })
          remapped.collectionIdMap.forEach((v, k) => collectionIdMap.set(k, v))
          for (const col of remapped.collections) {
            index.takenIds.add(col.id)
            await collectionRepo.save({
              id: col.id,
              name: col.name,
              orderId: col.orderId,
              isCollection: true,
              parent: col.parentId ? { id: col.parentId } : null,
            })
            advance()
          }
        }

        const workingNames = new Set(index.takenNames)
        const claimedTargets = new Set<string>()
        const usedConnectionIds = new Set(index.takenIds)
        const now = time.getNowDate()

        for (const { conn } of selectedEntries) {
          const mappedParentId = conn.parentId ? (collectionIdMap.get(conn.parentId) ?? null) : null
          const matched = mode === 'overwrite' ? resolveMatch(conn, index) : null

          if (matched && !claimedTargets.has(matched.target.id)) {
            const targetId = matched.target.id
            claimedTargets.add(targetId)
            if (activeIds.has(targetId)) {
              throw new Error(`Cannot overwrite active connection "${matched.target.name}"; please stop it first`)
            }
            const existing = await connectionRepo
              .createQueryBuilder('cn')
              .leftJoinAndSelect('cn.will', 'will')
              .where('cn.id = :id', { id: targetId })
              .getOne()
            if (!existing) {
              throw new Error(`Matched connection "${matched.target.name}" no longer exists`)
            }

            const certResult = this.applyCertificates(conn, validated, targetId, rollbackFiles)
            warnings.push(...certResult.warnings)

            const willEntity = await this.persistWillForOverwrite(existing, conn, manager, willRepo)
            const entityPatch = this.buildConnectionEntityFields(conn, validated, {
              id: targetId,
              name: conn.name,
              clientId: conn.clientId,
              parentId: mappedParentId,
              ca: certResult.ca,
              cert: certResult.cert,
              key: certResult.key,
              will: willEntity,
              isOverwrite: true,
              now,
              existing,
              clearMessages,
            })

            await connectionRepo.save(entityPatch)
            await this.replaceSubscriptions(subscriptionRepo, subscriptionService, targetId, conn.subscriptions ?? [])

            if (clearMessages) {
              await topicNodeService.deleteTopicNodesForConnection(targetId, manager)
              await messageRepo.delete({ connectionId: targetId })
            }

            overwrittenIds.push(targetId)
            advance(1 + (conn.subscriptions?.length ?? 0))
            continue
          }

          const newId =
            conn.id && !usedConnectionIds.has(conn.id) ? conn.id : this.generateUniqueId(usedConnectionIds, uuidv4)
          usedConnectionIds.add(newId)

          const resolvedName = makeUniqueName(conn.name, workingNames)
          workingNames.add(resolvedName)

          const clientId = regenerateClientId ? getClientId() : conn.clientId
          const certResult = this.applyCertificates(conn, validated, newId, rollbackFiles)
          warnings.push(...certResult.warnings)

          let savedWill: WillEntity | null = null
          if (conn.will) {
            savedWill = await willRepo.save(this.buildWillEntity(conn.will))
          }

          const entityData = this.buildConnectionEntityFields(conn, validated, {
            id: newId,
            name: resolvedName,
            clientId,
            parentId: mappedParentId,
            ca: certResult.ca,
            cert: certResult.cert,
            key: certResult.key,
            will: savedWill,
            isOverwrite: false,
            now,
          })

          await connectionRepo.save(entityData)
          await this.replaceSubscriptions(subscriptionRepo, subscriptionService, newId, conn.subscriptions ?? [])

          addedIds.push(newId)
          advance(1 + (conn.subscriptions?.length ?? 0))
        }
      })
    } catch (err) {
      this.rollbackCertFiles(rollbackFiles)
      throw err
    }

    progress?.(1)
    return {
      added: addedIds.length,
      overwritten: overwrittenIds.length,
      skipped: validated.connections.length - selectedEntries.length,
      addedIds,
      overwrittenIds,
      warnings,
    }
  }

  private normalizeIncomingPackage(pkg: ConnectionPackage): ConnectionPackage {
    const validated = validatePackage(pkg)
    return decodePackageBinaryFields(validated)
  }

  private hasCertificatePath(entity: ConnectionEntity): boolean {
    return Boolean(entity.ca || entity.cert || entity.key)
  }

  private readCertificatesForEntity(entity: ConnectionEntity, includeSecrets: boolean): PackageCertificates {
    const result: PackageCertificates = { ca: null, cert: null, key: null }
    for (const field of CERT_FIELDS) {
      const sourcePath = entity[field]
      if (!sourcePath) continue
      const fileName = path.basename(sourcePath)
      if (!includeSecrets && field === 'key') {
        result.key = { fileName, content: null, sourcePath }
        continue
      }
      result[field] = this.readSingleCertificate(sourcePath, fileName)
    }
    return result
  }

  private readSingleCertificate(sourcePath: string, fileName: string): PackageCertificateEntry {
    try {
      const buffer = fs.readFileSync(sourcePath)
      return {
        fileName,
        content: buffer.toString('base64'),
        sourcePath,
      }
    } catch {
      return {
        fileName,
        content: null,
        sourcePath,
        missing: true,
      }
    }
  }

  private async loadCollectionsForConnections(
    connections: ConnectionEntity[],
    includeAll: boolean,
  ): Promise<CollectionBackup[]> {
    const treeRepo = this.collectionRepository.manager.getTreeRepository(CollectionEntity)
    const all = await treeRepo
      .createQueryBuilder('collection')
      .leftJoinAndSelect('collection.parent', 'parent')
      .getMany()
    const flat: CollectionBackup[] = all.map(({ id, name, orderId, parent }) => ({
      id,
      name,
      orderId,
      isCollection: true,
      parentId: parent?.id ?? null,
    }))
    if (includeAll) {
      return this.orderCollectionsParentFirst(flat)
    }
    const needed = collectAncestorCollectionIds(flat, connections)
    return this.orderCollectionsParentFirst(flat.filter((col) => needed.has(col.id)))
  }

  private orderCollectionsParentFirst(collections: CollectionBackup[]): CollectionBackup[] {
    const byId = new Map(collections.map((col) => [col.id, col]))
    const children = new Map<string, CollectionBackup[]>()
    const ordered = collections.filter((col) => !col.parentId || !byId.has(col.parentId))
    for (const col of collections) {
      if (!col.parentId || !byId.has(col.parentId)) continue
      const list = children.get(col.parentId) ?? []
      list.push(col)
      children.set(col.parentId, list)
    }
    for (let i = 0; i < ordered.length; i++) {
      const kids = children.get(ordered[i].id)
      if (kids) ordered.push(...kids)
    }
    return ordered
  }

  private async loadLocalSnapshot(
    activeConnectionIds: string[],
    manager: EntityManager = this.connectionRepository.manager,
  ): Promise<LocalSnapshot> {
    const connections = await manager
      .getRepository(ConnectionEntity)
      .createQueryBuilder('cn')
      .select(['cn.id', 'cn.name', 'cn.host', 'cn.port', 'cn.clientId', 'cn.parentId', 'cn.orderId'])
      .getMany()
    const collections = await manager
      .getRepository(CollectionEntity)
      .createQueryBuilder('col')
      .select(['col.id'])
      .getMany()
    return {
      connections: connections.map((cn) => ({
        id: cn.id!,
        name: cn.name,
        host: cn.host,
        port: cn.port,
        clientId: cn.clientId,
        parentId: cn.parentId ?? null,
        orderId: cn.orderId,
      })),
      collectionIds: collections.map((col) => col.id),
      activeConnectionIds,
    }
  }

  private buildWillEntity(will: NonNullable<PackageConnection['will']>): WillEntity {
    const props = will.properties ?? {}
    const correlationData = binaryToUtf8(props.correlationData, 'will.properties.correlationData')
    return {
      lastWillTopic: will.lastWillTopic ?? '',
      lastWillPayload: will.lastWillPayload ?? '',
      lastWillPayloadType: will.lastWillPayloadType ?? 'Plaintext',
      lastWillQos: will.lastWillQos ?? 0,
      lastWillRetain: Boolean(will.lastWillRetain),
      willDelayInterval: props.willDelayInterval ?? null,
      payloadFormatIndicator: props.payloadFormatIndicator ?? null,
      messageExpiryInterval: props.messageExpiryInterval ?? null,
      contentType: props.contentType ?? '',
      responseTopic: props.responseTopic ?? null,
      correlationData: correlationData ?? null,
      userProperties: props.userProperties ? JSON.stringify(props.userProperties) : null,
    }
  }

  private async persistWillForOverwrite(
    existing: ConnectionEntity,
    incoming: PackageConnection,
    manager: EntityManager,
    willRepo: Repository<WillEntity>,
  ): Promise<WillEntity | null> {
    if (!incoming.will) {
      if (existing.will?.id) {
        const oldWillId = existing.will.id
        // Clear FK BEFORE deleting WillEntity: ConnectionEntity.will has ON DELETE CASCADE.
        await manager
          .createQueryBuilder()
          .update(ConnectionEntity)
          .set({ will: null as unknown as WillEntity })
          .where('id = :id', { id: existing.id })
          .execute()
        await willRepo.delete(oldWillId)
      }
      return null
    }
    const entity = this.buildWillEntity(incoming.will)
    if (existing.will?.id) {
      return await willRepo.save({ ...entity, id: existing.will.id })
    }
    return await willRepo.save(entity)
  }

  private buildConnectionEntityFields(
    conn: PackageConnection,
    pkg: ConnectionPackage,
    ctx: {
      id: string
      name: string
      clientId: string
      parentId: string | null
      ca: string
      cert: string
      key: string
      will: WillEntity | null
      isOverwrite: boolean
      now: string
      existing?: ConnectionEntity
      clearMessages?: boolean
    },
  ): Partial<ConnectionEntity> {
    const props = conn.properties
    const authData = props
      ? binaryToUtf8(props.authenticationData, `connections[${conn.name}].properties.authenticationData`)
      : null

    const entity: Partial<ConnectionEntity> = {
      id: ctx.id,
      name: ctx.name,
      clientId: ctx.clientId,
      clean: Boolean(conn.clean),
      protocol: conn.protocol ?? 'mqtt',
      host: conn.host,
      port: conn.port,
      keepalive: conn.keepalive ?? 60,
      connectTimeout: conn.connectTimeout ?? 10,
      reconnect: Boolean(conn.reconnect),
      reconnectPeriod: conn.reconnectPeriod ?? 4000,
      username: conn.username ?? '',
      password: (conn.password ?? null) as unknown as string,
      path: conn.path ?? '',
      certType: conn.certType ?? '',
      ssl: Boolean(conn.ssl),
      mqttVersion: conn.mqttVersion ?? '4.0',
      clientIdWithTime: Boolean(conn.clientIdWithTime),
      parentId: ctx.parentId,
      rejectUnauthorized: conn.rejectUnauthorized === undefined ? true : conn.rejectUnauthorized,
      ALPNProtocols: conn.ALPNProtocols ?? null,
      ca: ctx.ca,
      cert: ctx.cert,
      key: ctx.key,
      isCollection: false,
      will: ctx.will ?? (null as unknown as WillEntity),
      updateAt: ctx.now,
      sessionExpiryInterval: props?.sessionExpiryInterval ?? null,
      receiveMaximum: props?.receiveMaximum ?? null,
      maximumPacketSize: props?.maximumPacketSize ?? null,
      topicAliasMaximum: props?.topicAliasMaximum ?? null,
      requestResponseInformation: props?.requestResponseInformation ?? null,
      requestProblemInformation: props?.requestProblemInformation ?? null,
      userProperties: props?.userProperties ? JSON.stringify(props.userProperties) : null,
      authenticationMethod: props?.authenticationMethod ?? null,
      authenticationData: authData ?? null,
    }

    if (ctx.isOverwrite && ctx.existing) {
      entity.createAt = ctx.existing.createAt
      entity.orderId = ctx.existing.orderId
      entity.unreadMessageCount = ctx.clearMessages ? 0 : ctx.existing.unreadMessageCount
    } else {
      entity.createAt = ctx.now
      entity.unreadMessageCount = 0
    }

    if (pkg.options.includesDrafts) {
      entity.pushMessage = conn.publishDraft ?? null
      if (conn.publishProperties) {
        const pubProps = conn.publishProperties
        const pubCorrelationData = binaryToUtf8(
          pubProps.correlationData,
          `connections[${conn.name}].publishProperties.correlationData`,
        )
        entity.pushPropsPayloadFormatIndicator = pubProps.payloadFormatIndicator ?? null
        entity.pushPropsMessageExpiryInterval = pubProps.messageExpiryInterval ?? null
        entity.pushPropsTopicAlias = pubProps.topicAlias ?? null
        entity.pushPropsResponseTopic = pubProps.responseTopic ?? null
        entity.pushPropsCorrelationData = pubCorrelationData ?? null
        entity.pushPropsUserProperties = pubProps.userProperties ? JSON.stringify(pubProps.userProperties) : null
        entity.pushPropsSubscriptionIdentifier = pubProps.subscriptionIdentifier ?? null
        entity.pushPropsContentType = pubProps.contentType ?? null
      } else {
        entity.pushPropsPayloadFormatIndicator = null
        entity.pushPropsMessageExpiryInterval = null
        entity.pushPropsTopicAlias = null
        entity.pushPropsResponseTopic = null
        entity.pushPropsCorrelationData = null
        entity.pushPropsUserProperties = null
        entity.pushPropsSubscriptionIdentifier = null
        entity.pushPropsContentType = null
      }
    }

    return entity
  }

  private async replaceSubscriptions(
    subscriptionRepo: Repository<SubscriptionEntity>,
    subscriptionService: SubscriptionService,
    connectionId: string,
    subscriptions: PackageConnection['subscriptions'],
  ): Promise<void> {
    const cleanSubs: SubscriptionModel[] = (subscriptions ?? []).map((sub) => {
      const { id: _id, ...rest } = sub
      return {
        ...rest,
        id: getSubscriptionId(),
        createAt: rest.createAt ?? time.getNowDate(),
      }
    })
    if (cleanSubs.length === 0) {
      await subscriptionRepo.delete({ connectionId })
      return
    }
    await subscriptionService.updateSubscriptions(connectionId, cleanSubs)
  }

  private applyCertificates(
    conn: PackageConnection,
    pkg: ConnectionPackage,
    targetConnectionId: string,
    rollbackFiles: CertFileRollback[],
  ): { ca: string; cert: string; key: string; warnings: string[] } {
    const result = {
      ca: conn.ca ?? '',
      cert: conn.cert ?? '',
      key: conn.key ?? '',
      warnings: [] as string[],
    }
    if (!pkg.options.includesCertificates || !conn.certificates) {
      return result
    }

    const targetDir = path.join(getManagedCertsRoot(), sanitizeCertFileName(targetConnectionId, 'ca'))
    for (const field of CERT_FIELDS) {
      const entry = conn.certificates[field]
      if (!entry) continue
      if (entry.missing) {
        result.warnings.push(`${conn.name}: missing certificate (${field})`)
        continue
      }
      if (entry.content === null || entry.content === undefined) {
        continue
      }
      const fieldDir = path.join(targetDir, field)
      fs.mkdirSync(fieldDir, { recursive: true })
      const safeName = sanitizeCertFileName(entry.fileName, field)
      const destPath = path.join(fieldDir, safeName)

      let previousContent: Buffer | null = null
      let previousMode: number | undefined
      if (fs.existsSync(destPath)) {
        previousContent = fs.readFileSync(destPath)
        previousMode = fs.statSync(destPath).mode
      }
      rollbackFiles.push({ filePath: destPath, previousContent, previousMode })

      const bytes = Buffer.from(entry.content, 'base64')
      if (field === 'key') {
        fs.writeFileSync(destPath, bytes, { mode: 0o600 })
        try {
          fs.chmodSync(destPath, 0o600)
        } catch {
          // Best-effort on platforms without POSIX permissions (e.g., Windows).
        }
      } else {
        fs.writeFileSync(destPath, bytes)
      }
      result[field] = destPath
    }
    return result
  }

  private rollbackCertFiles(rollbackFiles: CertFileRollback[]): void {
    for (let i = rollbackFiles.length - 1; i >= 0; i--) {
      const item = rollbackFiles[i]
      try {
        if (item.previousContent === null) {
          if (fs.existsSync(item.filePath)) fs.unlinkSync(item.filePath)
        } else {
          fs.writeFileSync(item.filePath, item.previousContent)
          if (item.previousMode !== undefined) {
            try {
              fs.chmodSync(item.filePath, item.previousMode)
            } catch {
              // Ignore chmod failures during rollback.
            }
          }
        }
      } catch {
        // Best-effort cleanup.
      }
    }
  }

  private generateUniqueId(taken: Set<string>, generator: () => string): string {
    let candidate = generator()
    while (taken.has(candidate)) {
      candidate = generator()
    }
    return candidate
  }
}
