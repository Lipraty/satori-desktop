import Schema from 'schemastery'

// Upstream SP packages do not mark tokens as secret. Expose no editor if
// their configuration shape no longer matches these refinements.
function gateway(schema: Schema) {
  const sections = schema.type === 'intersect' ? schema.list! : [schema]
  const connection = sections.find(section => section.type === 'object'
    && section.dict?.baseUrl?.type === 'string' && section.dict.token?.type === 'string')
  if (!connection) return
  const { baseUrl, token, ...rest } = connection.dict!
  const settings = Schema.object({
    ...rest,
    baseUrl: baseUrl.pattern(/^https?:\/\/[^@/?#\s]+(?:\/[^?#\s]*)?$/i),
    token: token.role('secret'),
  })
  return schema.type === 'intersect' ? Schema.intersect(sections.map(section => section === connection ? settings : section)) : settings
}

function server(schema: Schema) {
  const { token, webhooks } = schema.dict ?? {}
  const fields = webhooks?.inner?.dict
  if (token?.type !== 'string' || fields?.token?.type !== 'string') return
  return Schema.object({
    ...schema.dict,
    token: token.role('secret'),
    webhooks: Schema.array(Schema.object({ ...fields, token: fields.token.role('secret') })),
  })
}

export const refinements = {
  '@satorijs/adapter-satori': { label: 'Satori Adapter', schema: gateway },
  '@satoriapp/platform-satori': { label: 'Satori', adapter: true, schema: gateway },
  '@satorijs/plugin-server': { label: 'Satori Server', schema: server },
}
