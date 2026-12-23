// Dry run only. Model the three-frame pattern reported for JP Kirigamine.
// No account, device ID, transport or live control. See docs/mymu-investigation.ja.md.
const {encode} = require('../lib/parse')

function withChecksum(frame) {
  frame[21] = -frame.subarray(1, 21).reduce((sum, byte) => sum + byte, 0)
  return frame.toString('hex')
}

function previewVanes(left, right) {
  const positions = [0, 1, 2, 3, 4, 5, 7]
  if (!positions.includes(left) || !positions.includes(right))
    throw new RangeError('Expected two vane positions (0, 1–5, 7)')

  // Synthetic baseline only. The existing encoder also sets mode, power,
  // temperature and other options, so this is NOT a vane-only live command.
  const {value1, value2} = encode({
    workState: true, workMode: 'cool', target: {coolingTemperature: 26},
  })
  const basic = Buffer.from(value2, 'hex')
  basic[5 + 1] |= 0x10
  basic[5 + 7] = right

  // No known cloud sample for subtype 0x33. Only fill documented fields.
  const extension = Buffer.alloc(22)
  basic.copy(extension, 0, 0, 5)
  extension[5] = 0x33
  extension[5 + 1] = 0x02
  extension[5 + 4] = left

  const values = [value1, withChecksum(basic), withChecksum(extension)]
  return '<CODE>' + values.map(v => '<VALUE>' + v + '</VALUE>').join('') + '</CODE>'
}

if (require.main === module) {
  const args = process.argv.slice(2)
  if (args.length !== 2 || args.some(s => !/^[0-57]$/.test(s))) {
    console.error('Usage: node tools/preview-vanes.js LEFT RIGHT (each 0, 1–5, 7)')
    process.exitCode = 1
  } else {
    console.log(previewVanes(Number(args[0]), Number(args[1])))
  }
}

module.exports = {previewVanes}
