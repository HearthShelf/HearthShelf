import { access } from 'node:fs/promises'
import test from 'node:test'
import assert from 'node:assert/strict'

const {
  copilotDiagnostic,
  copilotLoginSpawn,
  needsPlaintextStorageApproval,
  parseCopilotLoginOutput,
  resolveCopilotCliPath,
} = await import('../copilotAuth.js')

test('extracts the official CLI device URL and one-time code', () => {
  const parsed = parseCopilotLoginOutput(
    '\u001b[2JTo authenticate, visit https://github.com/login/device and enter code ABCD-1234\r\nWaiting for authorization…',
  )
  assert.deepEqual(parsed, {
    verificationUri: 'https://github.com/login/device',
    userCode: 'ABCD-1234',
  })
})

test('ignores unrelated Copilot CLI output', () => {
  assert.equal(parseCopilotLoginOutput('Waiting for authorization...'), null)
})

test('keeps CLI errors while redacting device codes and tokens', () => {
  const diagnostic = copilotDiagnostic(
    'To authenticate, visit https://github.com/login/device and enter code ABCD-1234\n' +
      'Waiting for authorization...\n' +
      'Credential write failed for github_pat_secretvalue and Bearer ghu_secretvalue\n',
  )
  assert.equal(
    diagnostic,
    'Credential write failed for [redacted-token] and Bearer [redacted-token]',
  )
})

test('recognizes the headless CLI storage confirmation', () => {
  assert.equal(
    needsPlaintextStorageApproval(
      'System keychain unavailable. Store token in plaintext config file? (y/N)',
    ),
    true,
  )
})

test('allocates a pseudo-terminal for headless Linux login', () => {
  const spawn = copilotLoginSpawn('/app/server/copilot cli/copilot', 'linux')
  assert.equal(spawn.command, 'script')
  assert.deepEqual(spawn.args.slice(0, 4), ['-q', '-e', '-f', '-c'])
  assert.equal(spawn.args[4], `'/app/server/copilot cli/copilot' 'login' '--device-code'`)
  assert.equal(spawn.args[5], '/dev/null')
})

test('runs the native CLI directly off Linux', () => {
  const spawn = copilotLoginSpawn('C:\\copilot\\copilot.exe', 'win32')
  assert.equal(spawn.command, 'C:\\copilot\\copilot.exe')
  assert.deepEqual(spawn.args, ['login', '--device-code'])
})

test('resolves the native Copilot CLI for this platform', async () => {
  const cliPath = resolveCopilotCliPath()
  assert.match(cliPath, /@github[\\/]copilot-[a-z0-9]+-[a-z0-9]+[\\/]copilot(\.exe)?$/)
  await access(cliPath)
})
