import { expect } from 'chai'
import { isForkVersion, upstreamVersion } from '@/utils/appVersion'

describe('app version helpers', () => {
  it('treats a suffixed build as a fork version', () => {
    expect(isForkVersion('1.13.3-plus')).to.equal(true)
    expect(isForkVersion('1.13.3')).to.equal(false)
  })

  it('maps a fork version to the upstream release it is based on', () => {
    expect(upstreamVersion('1.13.3-plus')).to.equal('1.13.3')
    expect(upstreamVersion('1.13.3')).to.equal('1.13.3')
  })
})
