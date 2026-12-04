import { existsSync } from 'node:fs'
import path from 'node:path'
import { getAgentInsightHome, loadAgentInsightEnv } from '../../src/lib/env'
import { coreEnvironment, readPrivate } from '../local-runtime.cjs'
import { readConfig } from '../project-storage.cjs'

export function loadPresetEnvironment() {
  const project = path.resolve('config/storage.local.json')
  if (!process.env.AGENT_INSIGHT_HOME && existsSync(project)) {
    process.env.AGENT_INSIGHT_HOME = readConfig(project).runtime.home
  }
  loadAgentInsightEnv()
  if (process.env.AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE) return
  const directory = path.join(getAgentInsightHome(), 'storage', 'core')
  const config = process.env.AGENT_INSIGHT_STORAGE_CORE_CONFIG ||
    ['external-service.json', 'trace-service.json'].map(name => path.join(directory, name)).find(existsSync)
  if (config) {
    const env = coreEnvironment(readPrivate(config), process.env)
    process.env.AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE = env.AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE
    process.env.AGENT_INSIGHT_STORAGE_CORE_URL = env.AGENT_INSIGHT_STORAGE_CORE_URL
  }
}
