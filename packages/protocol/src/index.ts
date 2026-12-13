// Only the data model used by SAP; the runtime API stays in Satori Core.
export type {
  BidiList,
  Channel,
  Direction,
  Friend,
  Guild,
  GuildMember,
  GuildRole,
  List,
  Login,
  Message,
  Methods,
  Order,
  User,
} from '@satorijs/protocol'
export * from './im.ts'
export * from './actions.ts'
export * from './errors.ts'
export * from './media.ts'
export * from './wire.ts'

type SnakeCase<S extends string> = S extends `${infer Head}${infer Tail}`
  ? `${Head extends Lowercase<Head> ? Head : `_${Lowercase<Head>}`}${SnakeCase<Tail>}` : S
export type Wire<T> = T extends readonly (infer Item)[] ? Wire<Item>[] : T extends object
  ? { [Key in keyof T as Key extends string ? SnakeCase<Key> : Key]: Wire<T[Key]> } : T
