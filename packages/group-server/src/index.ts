export { default } from '@cordisjs/group'

export const initial = [
  { id: 'satori', name: '@satorijs/core', inject: ['std:http'] },
  { id: 'database', name: '@cordisjs/database' },
  { id: 'sqlite', name: '@satoriapp/im/sqlite', config: { path: 'im.sqlite' } },
  { id: 'im', name: '@satoriapp/im' },
]
