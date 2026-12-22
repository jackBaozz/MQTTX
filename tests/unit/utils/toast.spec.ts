import { expect } from 'chai'
import { DEFAULT_TOAST_DURATION, withDefaultToastDuration } from '@/utils/toast'

describe('toast default duration', () => {
  const makeToast = () => {
    const calls: any[] = []
    const toast: any = (options: any) => {
      calls.push(options)
      return { calls }
    }
    ;['success', 'warning', 'info', 'error'].forEach((type) => {
      toast[type] = (options: any) => {
        calls.push({ ...options, type })
      }
    })
    toast.closeAll = () => calls.push('closeAll')
    return { toast, calls }
  }

  it('defaults to 1.5 seconds', () => {
    expect(DEFAULT_TOAST_DURATION).to.equal(1500)
  })

  it('adds the default duration to plain options and string messages', () => {
    const { toast, calls } = makeToast()
    const wrapped = withDefaultToastDuration(toast)
    wrapped({ title: 'connected' })
    wrapped('plain message')
    expect(calls[0]).to.deep.equal({ title: 'connected', duration: 1500 })
    expect(calls[1]).to.deep.equal({ message: 'plain message', duration: 1500 })
  })

  it('keeps an explicit duration and forwards variant calls', () => {
    const { toast, calls } = makeToast()
    const wrapped: any = withDefaultToastDuration(toast)
    wrapped({ title: 'action', duration: 4000 })
    wrapped.success('saved')
    wrapped.error({ message: 'failed', duration: 2000 })
    wrapped.closeAll()
    expect(calls[0]).to.deep.equal({ title: 'action', duration: 4000 })
    expect(calls[1]).to.deep.equal({ message: 'saved', duration: 1500, type: 'success' })
    expect(calls[2]).to.deep.equal({ message: 'failed', duration: 2000, type: 'error' })
    expect(calls[3]).to.equal('closeAll')
  })
})
