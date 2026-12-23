const {test} = require('node:test')
const assert = require('node:assert/strict')
const {xml2js} = require('xml-js')
const parse = require('../lib/parse')
const {inspectStatus} = require('../tools/inspect-legacy-status')
const {previewVanes} = require('../tools/preview-vanes')

// Synthetic responses only. Offsets are relative to the command byte.
function frame(type, command, fields = {}) {
  const data = Buffer.alloc(16)
  data[0] = command
  for (const [offset, value] of Object.entries(fields)) data[offset] = value
  const bytes = Buffer.from([0xfc, type, 1, 0x30, 16, ...data, 0])
  bytes[21] = -bytes.subarray(1).reduce((sum, byte) => sum + byte, 0)
  return bytes.toString('hex')
}

function response(...frames) {
  return '<LSV><CODE>' + frames.map(f => '<VALUE>' + f + '</VALUE>').join('') + '</CODE></LSV>'
}

const settings = (common, candidate) => frame(0x62, 2, {3: 1, 4: 3, 7: common, 15: candidate})
const temperatures = room => frame(0x62, 3, {5: 0x90, 7: 128 + room * 2})
const capabilities = flags => frame(0x7b, 0xc9, {6: flags})

function decoded(...frames) {
  const state = {}
  parse.status(state, response(...frames))
  return state
}

test('legacy status reads temperature but ignores both vane bytes', () => {
  const base = decoded(settings(1, 2), temperatures(21.5))
  assert.deepEqual(base, {workState: true, workMode: 'cool', roomTemp: 21.5, outsideTemp: 8})
  assert.deepEqual(decoded(settings(5, 2), temperatures(21.5)), base)
  assert.deepEqual(decoded(settings(1, 5), temperatures(21.5)), base)
  assert.equal(decoded(settings(1, 2), temperatures(22)).roomTemp, 22)
})

test('watch boolean and capability flags do not yield image data', () => {
  const base = decoded(settings(1, 2), temperatures(21.5))
  assert.deepEqual(decoded(settings(1, 2), temperatures(21.5), capabilities(0x48)), base)
  for (const bit of [0, 4]) {
    assert.deepEqual(decoded(settings(1, 2), temperatures(21.5), frame(0x62, 9, {5: bit})),
      {...base, isWatch: Boolean(bit)})
  }
})

test('inspect only candidate fields and distinguish absent flags from false', () => {
  assert.deepEqual(inspectStatus(response(settings(2, 5))), {
    settings: [{verticalByte7: 2, unconfirmedByte15: 5}], capabilities: [], thermalImageEnabled: [], skipped: 0,
  })
  assert.deepEqual(inspectStatus(response(capabilities(0), capabilities(8), capabilities(64), temperatures(22))), {
    settings: [],
    capabilities: [
      {thermalImageFlag: false, touchFlowFlag: false},
      {thermalImageFlag: true, touchFlowFlag: false},
      {thermalImageFlag: false, touchFlowFlag: true},
    ],
    thermalImageEnabled: [],
    skipped: 1,
  })
  const states = [0, 1, 255].map(bit => frame(0x62, 9, {7: bit}))
  assert.deepEqual(inspectStatus(response(...states)).thermalImageEnabled, [false, true, null])
  assert.throws(() => inspectStatus(response(settings(2, 5).replace('fc62', 'fc7b'))), /checksum/)
  assert.throws(() => inspectStatus('<CSV/>'), /LSV/)
})

test('dry run keeps the two vane positions separate for all 49 pairs', () => {
  const positions = [0, 1, 2, 3, 4, 5, 7]
  for (const left of positions) {
    for (const right of positions) {
      const values = xml2js(previewVanes(left, right), {compact: true}).CODE.VALUE
      const packets = values.map(v => Buffer.from(v._text, 'hex'))
      assert.deepEqual(packets.map(p => p[5]), [8, 1, 0x33])
      for (const packet of packets) {
        assert.equal(packet.length, 22)
        assert.equal(packet.subarray(1).reduce((a, b) => a + b, 0) % 256, 0)
      }
      assert.equal(packets[1][6] & 0x10, 0x10)
      assert.equal(packets[1][12], right)
      assert.equal(packets[1][20], 0x42)
      assert.equal(packets[2][6], 0x02)
      assert.equal(packets[2][9], left)
    }
  }
  assert.throws(() => previewVanes(6, 2), RangeError)
  assert.throws(() => previewVanes(2, -1), RangeError)
})

test('inspect outgoing legacy XML with an offline fetch stub', async t => {
  const calls = []
  const fetchPath = require.resolve('node-fetch')
  const servicePath = require.resolve('../lib/service')
  const previousFetch = require.cache[fetchPath]
  t.after(() => {
    delete require.cache[servicePath]
    if (previousFetch) require.cache[fetchPath] = previousFetch
    else delete require.cache[fetchPath]
  })
  require.cache[fetchPath] = {loaded: true, exports: async (url, options) => {
    assert.equal(new URL(url).pathname, '/RacEstVis/rac/smart/')
    const values = xml2js(options.body, {compact: true}).CSV.CODE.VALUE
    calls.push(values.map(v => Buffer.from(v._text, 'hex')))
    return {text: async () => response(settings(1, 2), temperatures(21.5))}
  }}
  const service = require('../lib/service')
  const secret = {user: 'offline', cookie: 'offline'}
  const unit = {serial: 'synthetic', workState: true,
    target: {coolingTemperature: 26, heatingTemperature: 22, dehumidity: 'normal'}}
  await service.getStatus(secret, {...unit})
  const commands = frames => frames.map(f => [f[1], f[5]])
  const status = calls.shift()
  assert.deepEqual(commands(status), [[0x42, 2], [0x42, 3], [0x42, 3]])
  // The last request repeats 0x03 but has the checksum for 0x09.
  assert.equal(status[2][21], Buffer.from(frame(0x42, 9), 'hex')[21])
  assert.notEqual(status[2][21], status[1][21])
  for (const workMode of ['cool', 'heat', 'auto', 'blow', 'dehumidity']) {
    await service.setStatus(secret, {...unit, workMode})
    const sent = calls.shift()
    assert.deepEqual(commands(sent), [[0x41, 8], [0x41, 1]])
    assert.equal(sent[0][6] & 0x80, 0) // thermal image enable update
    const data = sent[1].subarray(5, 21)
    assert.equal(data[1] & 0x10, 0) // vertical vane update
    assert.equal(data[2] & 0x01, 0) // horizontal vane update
    if (workMode === 'cool') {
      assert.equal(data[14], 128 + 26 * 2)
      await service.setStatus(secret, {...unit, workMode, target: {...unit.target, coolingTemperature: 26.5}})
      assert.equal(calls.shift()[1][5 + 14], 128 + 26.5 * 2)
    }
  }
})
