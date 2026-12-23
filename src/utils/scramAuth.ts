export type ScramAlgorithm = 'SCRAM-SHA-1' | 'SCRAM-SHA-256' | 'SCRAM-SHA-512'

/**
 * Browser/Tauri stub: MQTT 5.0 SCRAM enhanced authentication executes natively
 * in the Rust MQTT backend.
 */
export class ScramAuth {
  constructor(_username: string, _password: string, _algorithm: ScramAlgorithm = 'SCRAM-SHA-256') {}

  clientFirst(): Buffer {
    throw new Error('SCRAM authentication executes in the Rust backend.')
  }

  clientFinal(_serverFirstData: Buffer): Buffer {
    throw new Error('SCRAM authentication executes in the Rust backend.')
  }
}
