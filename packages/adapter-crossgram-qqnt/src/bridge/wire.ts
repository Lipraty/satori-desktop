// JSON fields used by the adapter from qqnt-bridge protocol v36.
export interface Status {
  ready: boolean
  loggedIn?: boolean
  selfUid?: string
  selfUin?: string
}

export interface DialogPage {
  conversations: Conversation[]
  nextCursor?: string
}

export interface ContactPage {
  users: User[]
  nextCursor?: string
}

export interface HistoryPage {
  messages: Message[]
}

export interface Conversation {
  id: string
  kind: 'direct' | 'group'
  title?: string
  avatarUrl?: string
  avatar?: Media
}

export interface User {
  id: string
  numericId?: string
  name?: string
  alias?: string
  avatar?: Media
  bot?: true
}

export interface Message {
  id: string
  conversationId: string
  senderId: string
  sender?: User
  timestamp: number // Unix seconds
  msgSeq?: string
  replyToId?: string
  parts: Part[]
  serviceAction?: { type: 'phone-call' } | { type: 'custom' | 'members-joined', text: string }
}

export type Event =
  | { type: 'message' | 'message-edit', conversation: Conversation, message: Message }
  | { type: 'message-delete', conversation: Conversation, messageIds: string[], timestamp: number }

export type Part =
  | TextPart
  | { type: 'markdown', content: string }
  | { type: 'media', media: Media }
  | { type: 'sticker', sticker: { title?: string, width?: number, height?: number, reference: object } }
  | { type: 'multi-forward', title: string, preview?: string }
  | { type: 'card', card: { title: string, description?: string, url?: string } }
  | { type: 'inline-keyboard' }

export interface TextPart {
  type: 'text'
  text: string
  entities?: Entity[]
}

export type Entity = { offset: number, length: number } & (
  | { type: 'mention', userId: string, numericId?: string }
  | { type: 'mention-all' }
  | { type: 'qq-face', faceId: string, faceType: number }
)

export interface Media {
  kind: 'image' | 'file'
  locator: object
  voice?: boolean
  name?: string
  width?: number
  height?: number
  duration?: number
  mimeType?: string
  size?: number
  preview?: { locator: object }
}

export interface SendMedia {
  kind: 'image' | 'video' | 'voice' | 'file'
  name: string
  mimeType?: string
  width?: number
  height?: number
  duration?: number
  size?: number
}

export interface SendManifest {
  conversationId: string
  replyToId?: string
  textParts?: TextPart[]
  media?: SendMedia[]
  mediaFraming?: 'length-prefixed-v1'
  parts?: (TextPart | { type: 'media', media: SendMedia })[]
}
