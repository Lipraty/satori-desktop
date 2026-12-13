import type { Rpc } from '@satoriapp/rpc'
import type { ConfigCreateParams, ConfigMutationResult, ConfigUpdateParams } from '../shared/protocol.ts'

export type * from '../shared/protocol.ts'
export { useConfigEditor } from './useConfigEditor.ts'
export { default as SchemaForm } from './components/SchemaForm.vue'
export { emptyConfig, pluginTones, schemaHasFields, filterEntries, indexEntries, sameDraft, type IsolateDraft, type ConfigDraft } from './editor.ts'

export interface ConfigTreeActions {
  update: (params: ConfigUpdateParams) => Promise<ConfigMutationResult>
  create: (params: ConfigCreateParams & { id: string }) => Promise<ConfigMutationResult>
  remove: (id: string) => Promise<ConfigMutationResult>
  reload: (id: string) => Promise<ConfigMutationResult>
}

export function configTreeActions(client: () => Rpc): ConfigTreeActions {
  return {
    create: async params => client().call('config.create', params),
    update: async params => client().call('config.update', params),
    remove: async id => client().call('config.remove', { id }),
    reload: async id => client().call('config.reload', { id }),
  }
}
