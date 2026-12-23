import { expect } from 'chai'
import { setupScramAuth, setupAuthHandler } from '@/utils/scramUtils'

describe('scramUtils (browser/Tauri stub)', () => {
  describe('setupScramAuth', () => {
    it('returns undefined when not MQTT 5.0, unsupported method, or deferred to Rust backend', () => {
      const record = {
        username: 'testuser',
        password: 'testpass',
        properties: { authenticationMethod: 'SCRAM-SHA-256' },
      } as ConnectionModel

      expect(setupScramAuth(record, { protocolVersion: 4, properties: {} })).to.be.undefined
      expect(
        setupScramAuth({ ...record, properties: { authenticationMethod: 'PLAIN' } } as ConnectionModel, {
          protocolVersion: 5,
          properties: {},
        }),
      ).to.be.undefined
      // In the browser/Tauri runtime, ScramAuth.clientFirst() throws because SCRAM runs natively in Rust.
      expect(setupScramAuth(record, { protocolVersion: 5, properties: {} })).to.be.undefined
    })
  })

  describe('setupAuthHandler', () => {
    it('handles AUTH packets, missing server data, and thrown errors', () => {
      const mockClient: any = { handleAuth: null }
      const calls: Buffer[] = []
      const mockScramAuth: any = {
        clientFinal: (data: Buffer) => {
          calls.push(data)
          return Buffer.from('final-response')
        },
      }
      setupAuthHandler(mockClient, mockScramAuth, 'SCRAM-SHA-256')
      expect(mockClient.handleAuth).to.be.a('function')

      let err: any
      let resp: any
      mockClient.handleAuth({ properties: { authenticationData: Buffer.from('server-data') } }, (e: any, r: any) => {
        err = e
        resp = r
      })
      expect(err).to.be.undefined
      expect(calls).to.deep.equal([Buffer.from('server-data')])
      expect(resp).to.deep.equal({
        cmd: 'auth',
        reasonCode: 0x18,
        properties: {
          authenticationMethod: 'SCRAM-SHA-256',
          authenticationData: Buffer.from('final-response'),
        },
      })

      mockClient.handleAuth({ properties: {} }, (e: any) => {
        err = e
      })
      expect(err).to.be.instanceOf(Error)
      expect(err.message).to.equal('No authentication data from server')

      mockScramAuth.clientFinal = () => {
        throw new Error('SCRAM error')
      }
      mockClient.handleAuth({ properties: { authenticationData: Buffer.from('server-data') } }, (e: any) => {
        err = e
      })
      expect(err.message).to.equal('SCRAM error')

      mockScramAuth.clientFinal = () => {
        throw 'string error'
      }
      mockClient.handleAuth({ properties: { authenticationData: Buffer.from('server-data') } }, (e: any) => {
        err = e
      })
      expect(err.message).to.equal('SCRAM authentication failed')
    })
  })
})
