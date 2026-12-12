// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
// Gateway part of install-jiuwen-enterprise.py. One non-persistent session pins all RPCs to one route.
const { randomUUID } = require('node:crypto')
const { createEnterpriseWs } = require('./enterprise-control.cjs')
const { connectWebSocket } = require('./ws-client.cjs')

async function main(account, agent, source, matches) {
  const target = await createEnterpriseWs({ configFile: account }).resolve(agent)
  const socket = await connectWebSocket(target.url, { headers: target.headers })
  let pending
  socket.on('close', () => pending?.reject(Error('Gateway closed the connection')))
  socket.on('message', raw => {
    const msg = JSON.parse(raw)
    if (!pending || msg.type !== 'res' || msg.id !== pending.id) return
    if (msg.ok) pending.resolve(msg.payload)
    else pending.reject(Error(String(msg.payload?.error ?? msg.error?.message ?? 'Gateway rejected the request')))
  })
  async function rpc(method, params) {
    const id = randomUUID()
    let timeout
    try {
      return await new Promise((resolve, reject) => {
        pending = { id, resolve, reject }
        timeout = setTimeout(() => reject(Error(method + ' timed out')), 30000)
        if (!socket.send(JSON.stringify({ type: 'req', method, params, id }))) reject(Error('Gateway closed'))
      })
    } finally { clearTimeout(timeout); pending = undefined }
  }
  try {
    const { session_id } = await rpc('session.create', { mode: 'agent', title: 'Insight extension setup',
      persist_session: false, create_token: randomUUID() })
    if (!session_id) throw Error('Gateway did not return a session')
    const name = 'insight_harbor_rail'
    const expected = 'InsightHarborWorkspaceRail'
    const ext = (method, params = {}) => rpc('extensions.' + method, { session_id, ...params })
    const inspect = async () => (await ext('list')).extensions.find(item => item.name === name)
    const toggle = async enabled => {
      try { await ext('toggle', { name, enabled }) }
      catch (e) {
        // A new administration session may not have a model instance for hot reload.
        if (!e.message.includes('set_agent_instance') || (await inspect())?.enabled !== enabled) throw e
      }
    }
    let current = await inspect()
    if (current && !['InsightHarborRail', 'InsightHarborPreflightRail', expected].includes(current.class_name))
      throw Error('Another Rail already owns ' + name)
    if (matches === 'check') {
      if (!current?.enabled || current.class_name !== expected) process.exitCode = 3
      return
    }
    if (matches === 'ensure' && current && current.class_name !== expected)
      throw Error('Existing Rail needs an administrator upgrade')
    if (matches === 'no' || current?.class_name !== expected) {
      if (current?.enabled) await toggle(false)
      if (current) await ext('delete', { name })
      try { await ext('import', { folder_path: source }) }
      catch (error) {
        if (matches !== 'ensure' || (await inspect())?.class_name !== expected) throw error
      }
      current = await inspect()
      if (current?.class_name !== expected) throw Error('Imported Rail has unexpected class')
      console.log('Rail imported')
    }
    if (!current?.enabled) {
      await toggle(true)
      console.log('Rail enabled')
    } else console.log('Rail already enabled')
    current = await inspect()
    if (!current?.enabled || current.class_name !== expected) throw Error('Gateway Rail verification failed')
  } finally { socket.close() }
}
main(...process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1 })
