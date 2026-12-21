import fs from 'fs'
import path from 'path'

/**
 * Wipes the SQLite database for a full rebuild. The caller must close every
 * connection first: leftover `-wal`/`-shm` sidecar files would otherwise let a
 * relaunched process read a half-wiped WAL, corrupting the fresh database.
 */
const rebuildDatabase = (filePath: string) => {
  const sidecars = [filePath, `${filePath}-wal`, `${filePath}-shm`]
  for (const file of sidecars) {
    try {
      if (fs.existsSync(file)) {
        fs.rmSync(file, { force: true })
      }
    } catch (error) {
      console.error(`Error removing ${path.basename(file)} while rebuilding database:`, error)
      throw error
    }
  }
  // Recreate the empty file so a first launch with no migrations still finds it.
  fs.writeFileSync(filePath, '')
  console.log('Database rebuilt successfully.')
}

export default rebuildDatabase
