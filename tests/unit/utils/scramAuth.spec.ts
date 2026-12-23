import { expect } from 'chai'
import { ScramAuth } from '@/utils/scramAuth'

describe('ScramAuth (browser/Tauri stub)', () => {
  it('constructs for supported SCRAM algorithms and defers execution to Rust backend', () => {
    for (const algorithm of ['SCRAM-SHA-1', 'SCRAM-SHA-256', 'SCRAM-SHA-512'] as const) {
      const auth = new ScramAuth('testuser', 'testpass', algorithm)
      expect(auth).to.be.instanceOf(ScramAuth)
      expect(() => auth.clientFirst()).to.throw('SCRAM authentication executes in the Rust backend.')
      expect(() => auth.clientFinal(Buffer.from('r=abc,s=c2FsdA==,i=4096'))).to.throw(
        'SCRAM authentication executes in the Rust backend.',
      )
    }
  })
})
