// Pure stdin/stdout bridge. No HA token or credentials required in Node.
const {localVanes} = require('../lib/service')
const {readFileSync} = require('node:fs')

try {
  const {xml, mac, positions} = JSON.parse(readFileSync(0, 'utf8'))
  const state = localVanes.readSettings(xml, mac)
  const request = positions === undefined ? undefined : localVanes.localRequest(xml, mac, positions)
  console.log(JSON.stringify({state, request}))
} catch {
  console.error('Invalid device, status or vertical vane request')
  process.exitCode = 1
}
