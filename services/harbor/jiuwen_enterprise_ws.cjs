// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
const { existsSync } = require('node:fs')
const { join } = require('node:path')
const { randomUUID } = require('node:crypto')
const { createInterface } = require('node:readline')

const runtime = ['../../scripts', '../..'].map(dir => join(__dirname, dir, 'jiuwen-enterprise-ws.cjs')).find(existsSync)
const { enterpriseWs, authorizedSocket } = require(runtime)

async function main(agentId, model) {
  const capability = await enterpriseWs.refresh()
  const agent = capability.agentCatalog.find(item => item.id === agentId)
  if (!agent?.ready || !agent.models.includes(model)) throw Error('Selected enterprise Agent or model is unavailable')
  const socket = authorizedSocket(await enterpriseWs.resolve(agentId))
  const pending = new Map()
  let round
  let session
  function emit(message) { process.stdout.write(JSON.stringify(message) + '\n') }
  function rpc(method, params, id = randomUUID()) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(Error('Enterprise WebSocket request timed out'))
      }, 10000)
      pending.set(id, message => {
        clearTimeout(timer)
        if (message.ok) resolve(message.payload)
        else reject(Error('Enterprise WebSocket request rejected'))
      })
      socket.send(JSON.stringify({ type: 'req', id, method, params }))
    })
  }
  socket.addEventListener('message', ({ data }) => {
    try {
      const msg = JSON.parse(data)
      const payload = msg.payload || {}
      if (msg.type === 'res') {
        const resolve = pending.get(msg.id)
        pending.delete(msg.id)
        resolve?.(msg)
      }
      if (!round || msg.type !== 'event' || payload.session_id !== session ||
          (payload.request_id && payload.request_id !== round.requestId)) return
      if (msg.event === 'chat.final' && payload.event_type !== 'runtime.accepted') {
        const content = payload.content ?? payload.text
        round.finish({ final: typeof content === 'string' ? content : '', failed: payload.error != null,
          requestId: payload.request_id })
      } else if (msg.event === 'chat.error' || msg.event === 'execution.error') {
        round.finish({ failed: true })
      }
    } catch { round?.finish({ failed: true }) }
  })
  socket.addEventListener('close', () => round?.finish({ failed: true }))
  const commands = createInterface({ input: process.stdin })
  try {
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', () => reject(Error('Could not open enterprise WebSocket')), { once: true })
    })
    const created = await rpc('session.create', {
      mode: 'agent', persist_session: false, title: 'Harbor Benchmark', create_token: randomUUID(),
    })
    session = created?.session_id
    if (!session) throw Error('Enterprise session ID missing')
    emit({ session })
    for await (const line of commands) {
      const request = JSON.parse(line)
      if (request.cancel) {
        await rpc('chat.cancel', { session_id: session, intent: 'cancel', wait_for_stop: true })
        emit({ cancelled: true })
        break
      }
      if (typeof request.content !== 'string' || round) throw Error('Invalid enterprise chat command')
      const current = {
        requestId: randomUUID(),
        finish(output) {
          if (round !== current) return
          round = undefined
          emit(output)
        },
      }
      round = current
      try {
        await rpc('chat.send', { session_id: session, mode: 'agent', model_name: model, content: request.content }, current.requestId)
      } catch { current.finish({ failed: true }) }
    }
  } finally {
    commands.close()
    socket.close()
  }
}

main(...process.argv.slice(2)).catch(() => {
  process.stdout.write('{"failed":true}\n')
  process.exitCode = 1
})
