const {xml2js} = require('xml-js')

// Positions 0 and 7 mean AUTO and SWING. 6 is not a defined position.
function position(value) {
  if (![0, 1, 2, 3, 4, 5, 7].includes(value))
    throw new RangeError('Unknown vertical vane position')
  return value
}

function frame(type, command, fields = {}) {
  const packet = Buffer.alloc(22)
  packet.set([0xfc, type, 1, 0x30, 16, command])
  for (const [offset, byte] of Object.entries(fields))
    packet[5 + Number(offset)] = byte
  packet[21] = -packet.subarray(1, 21).reduce((sum, byte) => sum + byte, 0)
  return packet.toString('hex')
}

function encodeVanes({left, right}) {
  // Some units move both vanes on a basic SET. Always apply left last.
  // Only the vertical vane flags are set. Never call the general power /
  // mode / temperature encoder or change 0x08 options for this operation.
  return {
    value1: frame(0x41, 0x01, {1: 0x10, 7: position(right), 15: 0x41}),
    value2: frame(0x41, 0x33, {1: 0x02, 4: position(left)}),
  }
}

function readSettings(xml, expectedMac) {
  const lsv = xml2js(xml, {compact: true}).LSV
  const actualMac = lsv?.MAC?._text?.replace(/:/g, '').toLowerCase()
  if (!/^[a-f0-9]{12}$/.test(expectedMac) || expectedMac !== actualMac)
    throw new Error('Device does not match Home Assistant')
  const connect = lsv?.CONNECT?._text
  if (!['ON', 'OFF'].includes(connect)) throw new Error('Unknown connection state')
  const values = lsv?.CODE?.VALUE
  const candidates = [values].flat().map(v => v?._text?.trim())
    .filter(hex => /^fc6201301002/i.test(hex))
  if (candidates.length !== 1 || !/^[0-9a-f]{44}$/i.test(candidates[0]))
    throw new Error('Expected one complete settings response')
  const packet = Buffer.from(candidates[0], 'hex')
  if (packet.subarray(1).reduce((sum, byte) => sum + byte, 0) % 256)
    throw new Error('Settings checksum mismatch')
  const data = packet.subarray(5, 21)
  if (data[3] > 2) throw new Error('Unknown power state')
  return {
    // Byte 15 is a candidate only. Do not infer physical movement from it.
    left: position(data[15]), right: position(data[7]),
    connect, power: data[3] !== 0, mode: data[4], fan: data[6],
    wide: data[10], energy: data[13], airflow: data[14],
    setpoint: data[11] >= 128 ? (data[11] - 128) / 2 : 31 - (data[5] & 15) + (data[5] & 16 ? 0.5 : 0),
  }
}

function localRequest(xml, expectedMac, positions) {
  const state = readSettings(xml, expectedMac)
  if (state.airflow !== 0) throw new Error('Sensor-directed airflow is active')
  const {value1, value2} = encodeVanes(positions)
  return '<CSV><CONNECT>' + state.connect + '</CONNECT><CODE><VALUE>' + value1 +
    '</VALUE><VALUE>' + value2 + '</VALUE></CODE></CSV>'
}

module.exports = {encodeVanes, readSettings, localRequest}
