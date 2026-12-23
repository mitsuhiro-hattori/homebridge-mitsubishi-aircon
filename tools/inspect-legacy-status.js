// Offline only. The candidate fields come from the CN105 references linked in
// docs/mymu-investigation.ja.md, not a specification of the MyMU Web API.
const {xml2js} = require('xml-js')

function inspectStatus(xml) {
  const values = xml2js(xml, {compact: true}).LSV?.CODE?.VALUE
  if (!values) throw new Error('Expected LSV/CODE/VALUE')
  const settings = []
  const capabilities = []
  const thermalImageEnabled = []
  let skipped = 0
  for (const value of [values].flat()) {
    const hex = value._text?.trim()
    if (!/^fc(?:62|7b)013010[0-9a-f]{34}$/i.test(hex)) {
      skipped++
      continue
    }
    const bytes = Buffer.from(hex, 'hex')
    if (bytes.subarray(1).reduce((sum, byte) => sum + byte, 0) % 256 !== 0)
      throw new Error('Invalid frame checksum')
    const data = bytes.subarray(5, 21)
    if (bytes[1] === 0x62 && data[0] === 0x02) {
      settings.push({verticalByte7: data[7], unconfirmedByte15: data[15]})
    } else if (bytes[1] === 0x62 && data[0] === 0x09) {
      thermalImageEnabled.push(data[7] <= 1 ? data[7] === 1 : null)
    } else if (bytes[1] === 0x7b && data[0] === 0xc9) {
      capabilities.push({
        thermalImageFlag: Boolean(data[6] & 0x08),
        touchFlowFlag: Boolean(data[6] & 0x40),
      })
    } else {
      skipped++
    }
  }
  return {settings, capabilities, thermalImageEnabled, skipped}
}

if (require.main === module) {
  try {
    const xml = require('node:fs').readFileSync(0, 'utf8')
    console.log(JSON.stringify(inspectStatus(xml), null, 2))
  } catch {
    // Avoid echoing XML, account details or identifiers in parser errors.
    console.error('入力を確認してください。旧サービスの状態応答 XML を標準入力で受け取ります。')
    process.exitCode = 1
  }
}

module.exports = {inspectStatus}
