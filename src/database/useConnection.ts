import fs from 'fs'
import path from 'path'
import { Connection, useContainer, createConnection } from 'typeorm'
import { Container } from 'typedi'
import ORMConfig from './database.config'

export interface initOptionModel {
  doMigrations: boolean
  undoMigrations: boolean
}

// WAL keeps readers (history paging, search) from blocking on the per-second
// message-write transactions, and multiple app processes (main, renderer,
// new windows) no longer fight over a rollback journal. busy_timeout absorbs
// the remaining cross-process write contention.
const applySQLitePragmas = async (connection: Connection): Promise<void> => {
  const pragmas = [
    'PRAGMA journal_mode = WAL',
    'PRAGMA synchronous = NORMAL',
    'PRAGMA busy_timeout = 5000',
    'PRAGMA cache_size = -8000',
    'PRAGMA temp_store = MEMORY',
  ]
  for (const pragma of pragmas) {
    try {
      await connection.query(pragma)
    } catch (error) {
      console.warn(`[Database] PRAGMA failed: ${pragma}`, error)
    }
  }
}

const useConnection = () => {
  let sqlConnection: Connection | undefined = undefined
  async function ConnectionInit(initOption: Partial<initOptionModel>) {
    useContainer(Container)
    sqlConnection = await createConnection(ORMConfig)
    await applySQLitePragmas(sqlConnection)
    if (initOption.doMigrations) {
      await sqlConnection.runMigrations()
    } else if (initOption.undoMigrations) {
      await sqlConnection.undoLastMigration()
    }
    return sqlConnection
  }
  async function ConnectionDestroy() {
    if (sqlConnection) {
      try {
        if (sqlConnection.isConnected) {
          try {
            await sqlConnection.query('PRAGMA optimize')
          } catch (error) {
            console.warn('[Database] PRAGMA optimize failed:', error)
          }
          await sqlConnection.close()
        }
      } catch (error) {
        console.error('[Database] Error closing database connection:', error)
        // Gracefully handle errors during connection close
      } finally {
        sqlConnection = undefined
      }
    }
  }
  return {
    ConnectionDestroy,
    ConnectionInit,
    sqlConnection,
  }
}
export default useConnection
