import { expect } from 'chai'
import { getSSLFile } from '@/utils/getFiles'

describe('getSSLFile (browser/Tauri stub)', () => {
  it('returns undefined because TLS certificate files are read natively in Rust', () => {
    expect(getSSLFile({ ca: 'test-ca.pem', cert: 'test-cert.pem', key: 'test-key.pem' })).to.be.undefined
    expect(getSSLFile({ ca: '', cert: '', key: '' })).to.be.undefined
  })
})
