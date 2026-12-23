import { expect } from 'chai'
import { TauriMqttClient } from '@/platform/mqtt'
import { createClient, getDefaultRecord } from '@/utils/mqttUtils'

describe('MQTT client message cleanup', () => {
  const originalWindow = (global as any).window

  beforeEach(() => {
    ;(global as any).window = {
      __TAURI__: {
        core: {
          invoke: async () => undefined,
        },
        event: {
          listen: async () => () => undefined,
        },
      },
    }
  })

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (global as any).window
    } else {
      ;(global as any).window = originalWindow
    }
  })

  it('returns a TauriMqttClient that supports on/off/emit for close listeners', async () => {
    const { curConnectClient: client } = await createClient(getDefaultRecord())
    expect(client).to.be.instanceOf(TauriMqttClient)
    let closes = 0
    const handler = () => {
      closes += 1
    }
    client.on('close', handler)
    client.emit('close')
    expect(closes).to.equal(1)
    client.off('close', handler)
    client.emit('close')
    expect(closes).to.equal(1)
  })
})
