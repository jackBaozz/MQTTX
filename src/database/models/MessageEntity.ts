import { Entity, Column, PrimaryGeneratedColumn, ManyToOne, JoinColumn, Index } from 'typeorm'
import ConnectionEntity from './ConnectionEntity'

type QoS = 0 | 1 | 2

@Entity('MessageEntity')
@Index('IDX_MessageEntity_time_id', ['createAt', 'id'])
// (connectionId, createAt, id, out) covers ORDER BY createAt DESC, id DESC and
// the row-value (createAt, id) cursor without a temp b-tree, and still serves
// the COUNT(*)/SUM(out) aggregate as a covering index.
@Index('IDX_MessageEntity_connection_createAt_id', ['connectionId', 'createAt', 'id', 'out'])
// (connectionId, out, createAt, id) lets the published/received tabs seek on
// `out` instead of walking every index entry of the connection.
@Index('IDX_MessageEntity_connection_out_createAt_id', ['connectionId', 'out', 'createAt', 'id'])
// (connectionId, topic, createAt, id) serves topic filtering plus its sort.
@Index('IDX_MessageEntity_connection_topic_createAt_id', ['connectionId', 'topic', 'createAt', 'id'])
export default class MessageEntity {
  @PrimaryGeneratedColumn('uuid')
  id?: string

  @Column({ type: 'varchar' })
  createAt!: string

  @Column({ type: 'boolean' })
  out!: boolean

  @Column({ type: 'varchar' })
  payload!: string

  @Column({ type: 'simple-enum', enum: [0, 1, 2], default: 0 })
  qos!: QoS

  @Column({ type: 'boolean' })
  retain!: boolean

  @Column({ type: 'varchar' })
  topic!: string

  @Column({ type: 'varchar', nullable: true })
  meta?: string

  // MQTT5 props begin
  @Column({ type: 'boolean', nullable: true })
  payloadFormatIndicator?: boolean

  @Column({ type: 'integer', nullable: true })
  messageExpiryInterval?: number

  @Column({ type: 'integer', nullable: true })
  topicAlias?: number

  @Column({ type: 'varchar', nullable: true })
  responseTopic?: string

  @Column({ type: 'varchar', nullable: true })
  correlationData?: string

  @Column({ type: 'varchar', nullable: true })
  userProperties?: string

  @Column({ type: 'integer', nullable: true })
  subscriptionIdentifier?: number

  @Column({ type: 'varchar', nullable: true })
  contentType?: string
  // MQTT5 props end

  // ManyToOne entities
  @ManyToOne(() => ConnectionEntity, (connection) => connection.messages, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'connection_id', referencedColumnName: 'id' })
  connection?: ConnectionEntity

  @Column({ name: 'connection_id', nullable: true })
  connectionId?: string | null
  // ManyToOne entities ends
}
