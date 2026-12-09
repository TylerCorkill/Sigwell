import { describe, expect, it } from 'vitest'
import { parseUa, parseUserAgent } from '../src/normalise/ua'

const MAC_CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'

describe('parseUserAgent', () => {
  it('wire/01 UA', () => {
    expect(parseUserAgent(MAC_CHROME)).toEqual({
      ua: {
        browser: 'Chrome',
        browserVersion: '142.0',
        os: 'macOS',
        osVersion: '14.6',
        deviceType: 'desktop',
        isBot: false,
      },
      botSuspected: false,
    })
  })

  it('Edge on Windows', () => {
    const r = parseUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.3595.53',
    )
    expect(r.ua).toMatchObject({
      browser: 'Edge',
      browserVersion: '142.0',
      os: 'Windows',
      osVersion: '10.0',
    })
  })

  it('Firefox on Linux (major-only gets .0)', () => {
    const r = parseUserAgent('Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130')
    expect(r.ua).toMatchObject({
      browser: 'Firefox',
      browserVersion: '130.0',
      os: 'Linux',
      deviceType: 'desktop',
    })
  })

  it('Safari on iPhone', () => {
    const r = parseUserAgent(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
    )
    expect(r.ua).toEqual({
      browser: 'Safari',
      browserVersion: '17.4',
      os: 'iOS',
      osVersion: '17.4',
      deviceType: 'mobile',
      isBot: false,
    })
  })

  it('Chrome on Android phone', () => {
    const r = parseUserAgent(
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36',
    )
    expect(r.ua).toMatchObject({
      browser: 'Chrome',
      os: 'Android',
      osVersion: '14.0',
      deviceType: 'mobile',
    })
  })

  it('Android without Mobile is a tablet', () => {
    const r = parseUserAgent(
      'Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
    )
    expect(r.ua.deviceType).toBe('tablet')
  })

  it('iPad', () => {
    const r = parseUserAgent(
      'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
    )
    expect(r.ua).toMatchObject({ os: 'iPadOS', osVersion: '17.4', deviceType: 'tablet' })
  })

  it('Googlebot', () => {
    const r = parseUserAgent(
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    )
    expect(r.botSuspected).toBe(true)
    expect(r.ua).toMatchObject({ deviceType: 'bot', isBot: true })
  })

  it('curl', () => {
    const r = parseUserAgent('curl/8.4.0')
    expect(r.botSuspected).toBe(true)
    expect(r.ua).toEqual({ deviceType: 'bot', isBot: true })
  })
})

describe('parseUa fallbacks', () => {
  it('mobile SDK os object', () => {
    expect(parseUa({ os: { name: 'iOS', version: '19.2' } }, 'write').ua).toEqual({
      os: 'iOS',
      osVersion: '19.2',
      deviceType: 'mobile',
      isBot: false,
    })
    expect(
      parseUa({ os: { name: 'iOS', version: '19' }, device: { type: 'ipad' } }, 'write').ua,
    ).toMatchObject({ osVersion: '19.0', deviceType: 'tablet' })
  })
  it('server key without UA', () => {
    expect(parseUa({}, 'server').ua).toEqual({ deviceType: 'server', isBot: false })
  })
  it('write key without UA', () => {
    expect(parseUa({ userAgent: '' }, 'write').ua).toEqual({ deviceType: 'unknown', isBot: false })
  })
})
