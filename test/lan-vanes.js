const {test} = require('node:test')
const assert = require('node:assert/strict')
const {xml2js} = require('xml-js')
const {localVanes} = require('../lib/service')
const mac = '020000000001'

function sample(left, right, flow = 0) {
  const bytes = Buffer.from([0xfc, 0x62, 1, 0x30, 16, 2, 0, 0, 1, 7, 0, 0, right, 0, 0, 3, 172, 0, 0, flow, left, 0])
  bytes[21] = -bytes.subarray(1).reduce((a, b) => a + b)
  return '<LSV><CONNECT>OFF</CONNECT><MAC>02:00:00:00:00:01</MAC><CODE><VALUE>' +
    bytes.toString('hex') + '</VALUE></CODE></LSV>'
}

test('LAN vane commands preserve connection and touch no other update flags', () => {
  const values = [0, 1, 2, 3, 4, 5, 7]
  for (const left of values) for (const right of values) {
    const xml = sample(left, right)
    const state = localVanes.readSettings(xml, mac)
    assert.deepEqual([state.left, state.right, state.power, state.mode], [left, right, true, 7])
    const request = localVanes.localRequest(xml, mac, {left, right})
    const csv = xml2js(request, {compact: true}).CSV
    assert.equal(csv.CONNECT._text, 'OFF')
    const packets = csv.CODE.VALUE.map(v => Buffer.from(v._text, 'hex'))
    assert.equal(packets.length, 2)
    for (const packet of packets) {
      assert.equal(packet.length, 22)
      assert.equal(packet.subarray(0, 5).toString('hex'), 'fc41013010')
      assert.equal(packet.subarray(1).reduce((sum, byte) => sum + byte, 0) % 256, 0)
    }
    assert.deepEqual([...packets[0].subarray(5, 21)], [1,16,0,0,0,0,0,right,0,0,0,0,0,0,0,65])
    assert.deepEqual([...packets[1].subarray(5, 21)], [51,2,0,0,left,0,0,0,0,0,0,0,0,0,0,0])
  }
})

test('reject mismatched identity, status errors and unsafe positions', () => {
  const request = (xml, id = mac) => localVanes.localRequest(xml, id, {left: 1, right: 5})
  assert.throws(() => request(sample(0, 0), '020000000002'), /match/)
  assert.throws(() => request(sample(0, 0).replace('OFF', 'UNKNOWN')), /connection/)
  assert.throws(() => request(sample(0, 0).replace(/..<\/VALUE>/, 'cc</VALUE>')), /checksum/)
  assert.throws(() => request(sample(0, 0, 1)), /airflow/)
  assert.throws(() => request(sample(6, 0)), RangeError)
  assert.throws(() => localVanes.localRequest(sample(1, 5), mac, {left: 6, right: 0}), RangeError)
  assert.throws(() => localVanes.encodeVanes({left: 2}), RangeError)
})
