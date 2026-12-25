import { Internal } from './internal.ts'

export { Internal }

// Local wire shapes from crossgram-qqnt protocol v36.
export type ChatType = 1 | 2 | 8 | 134

export interface LoginStatus {
  phase: 'initializing' | 'connected' | 'waiting-for-scan' | 'scanned' | 'authenticated' | 'logged-in' | 'failed'
  connected: boolean
  qrAvailable: boolean
  qrcodeUrl?: string
  expiresAt?: string
  pollIntervalMs?: number
  scannedAvatarUrl?: string
  uin?: string
  nickName?: string
  error?: string
  autoLogin: 'pending' | 'enabled' | 'disabled' | 'unsupported' | 'failed'
}

export interface Status {
  protocolVersion: number
  ready: boolean
  selfUid?: string
  selfUin?: string
  login?: LoginStatus
}

export interface Conversation {
  id: string
  kind: 'group' | 'direct'
  title: string
  peerUid: string
  peerUin: string
  chatType: ChatType
  avatar?: Media
  avatarUrl?: string
  participantCount?: number
  selfRole?: 'owner' | 'administrator' | 'member'
  groupMsgMask?: number
  unreadCount?: number
  lastMessage?: Message
  firstUnread?: { msgSeq: string; msgTime: string }
  readInboxMaxMessage?: Message
}

export interface User {
  id: string
  name: string
  numericId?: string
  alias?: string
  signature?: string
  avatar?: Media
  avatarUrl?: string
  bot?: true
}

export interface Member {
  user: User
  role: 'owner' | 'administrator' | 'member'
}

export interface DialogPage {
  conversations: Conversation[]
  nextCursor?: string
  total: number
}

export interface ContactPage {
  users: User[]
  nextCursor?: string
}

export interface MemberPage {
  members: Member[]
  total?: number
  nextCursor?: string
}

export interface HistoryQuery {
  cursor?: string
  limit?: number
  beforeId?: string
  afterId?: string
  aroundUnreadSeq?: string
  latest?: 1
  beforeSeq?: string
}

export interface HistoryPage {
  messages: Message[]
  nextCursor?: string
  sequenceRange?: { min: string; max: string }
}

// Native locators are passed back intact. Avatar fallbacks can be synthesized locally.
interface NativeMediaLocator {
  messageId: string
  elementId: string
  chatType: ChatType
  peerUid: string
  kind: 'image' | 'file' | 'voice'
  fileName: string
  fileSize?: string
  sourcePath?: string
  sourceSize?: number
  sourceMtimeMs?: number
  filePath?: string
  fileUuid?: string
  fileSubId?: string
  fileBizId?: number
  md5?: string
  sha?: string
  sha3?: string
  file10MMd5?: string
  originImageUrl?: string
  imageSpec?: 0 | 198 | 720
  videoCodecFormat?: number
  avatarUin?: string
  avatarUrl?: string
}

export type MediaLocator = NativeMediaLocator | (Partial<NativeMediaLocator> & { kind: 'image' } & (
  | { avatarUin: string }
  | { avatarUrl: string }
))

export interface Media {
  id: string
  kind: 'image' | 'file'
  voice?: boolean
  name?: string
  mimeType?: string
  size?: number
  width?: number
  height?: number
  duration?: number
  transcript?: string
  preview?: {
    mimeType?: string
    size: number
    width: number
    height: number
    locator: MediaLocator
  }
  locator: MediaLocator
}

export interface GroupFile {
  type: 'file'
  id: string
  parentId: string
  name: string
  size: number
  uploadTime: number
  modifyTime: number
  expiresAt?: number
  downloadCount: number
  uploaderId: string
  uploaderName: string
  busId: number
  media: Media
}

export interface GroupFileFolder {
  type: 'folder'
  id: string
  parentId: string
  name: string
  createTime: number
  modifyTime: number
  creatorId: string
  creatorName: string
  fileCount: number
}

export interface GroupFilePage {
  items: (GroupFile | GroupFileFolder)[]
  nextCursor?: string
  total?: number
}

export type StickerReference =
  | {
    kind: 'sysface'
    faceId: string
    faceType: number
    name: string
    packId?: string
    stickerId?: string
    sourceType?: number
    stickerType?: number
    resultId?: string
    imageType?: number
    width?: number
    height?: number
    animated: true
    url?: string
  }
  | {
    kind: 'market'
    packageId: string
    stickerId: string
    name: string
    key: string
    width: number
    height: number
    animated: boolean
    mimeType?: 'image/gif' | 'image/apng' | 'image/png'
    staticPath?: string
    staticSize?: number
    dynamicPath?: string
    favoriteResId?: string
  }
  | {
    kind: 'favorite'
    resId: string
    path: string
    name: string
    md5?: string
    size?: number
    width?: number
    height?: number
    animated: boolean
    mimeType?: 'image/gif' | 'image/apng' | 'image/png' | 'image/jpeg' | 'image/webp' | 'image/bmp'
    url?: string
    locator?: MediaLocator
  }

export interface Sticker {
  stickerId: string
  packId?: string
  title?: string
  format: 'static' | 'animated'
  mimeType: string
  width?: number
  height?: number
  size?: number
  version?: number
  reference: StickerReference
}

export interface StickerPackSummary {
  packId: string
  title: string
  count?: number
  version?: number
}

export interface StickerPack extends StickerPackSummary {
  stickers: Sticker[]
}

export interface StickerPackPage {
  packs: StickerPackSummary[]
  nextCursor?: string
}

export interface SavedStickerPage {
  stickers: Sticker[]
  nextCursor?: string
}

export interface Face {
  faceId: string
  name?: string
  source: 'local' | 'remote'
  mimeType?: string
  url?: string
}

export interface AssetMeta {
  size: number
  version: number
  mimeType?: string
  width?: number
  height?: number
  entry?: string
  source: 'path' | 'bundle' | 'payload'
  reactionKey?: string
}

export interface ReactionDefinition {
  key: string
  title?: string
  presentation:
    | { type: 'emoji'; emoticon: string }
    | {
      type: 'custom'
      alt: string
      resource: {
        version: number
        format: 'static' | 'video'
        mimeType: 'image/png' | 'video/webm'
        width: number
        height: number
        size?: number
        locator: { reactionKey: string }
      }
    }
}

export interface ReactionSummary {
  key: string
  count: number
  selected?: boolean
  recentActors?: { userId: string }[]
}

export interface ReactionState {
  reactions: ReactionSummary[]
  maxSelected: number
}

export interface ReactionContext extends ReactionState {
  available: ReactionDefinition[]
}

export interface ReactionPage {
  state: ReactionState
  actors: { reactionKey: string; actor: { userId: string } }[]
  nextOffset?: string
}

export type Entity = { offset: number; length: number } & (
  | { type: 'mention'; userId: string; numericId?: string }
  | { type: 'mention-all' }
  | { type: 'qq-face'; faceId: string; faceType: number }
)

export interface TextPart {
  type: 'text'
  text: string
  entities?: Entity[]
}

export interface ServiceMember {
  id: string
  name?: string
}

export type ServiceAction =
  | { type: 'custom'; text: string }
  | { type: 'phone-call' }
  | {
    type: 'members-joined'
    text: string
    members: ServiceMember[]
    actor?: ServiceMember
    viaInviteLink?: true
  }

export interface InlineKeyboardButton {
  id: string
  label: string
  visitedLabel: string
  style: number
  type: number
  clickLimit: number
  unsupportTips: string
  data: string
  atBotShowChannelList: boolean
  permissionType: number
  specifyRoleIds: string[]
  specifyTinyids: string[]
}

export interface InlineKeyboard {
  botAppid: string
  rows: { buttons: InlineKeyboardButton[] }[]
}

export interface GroupInvite {
  groupCode: string
  msgSeq: string
}

export interface Card {
  kind: 'mini-app' | 'link' | 'music' | 'contact' | 'location' | 'application'
  title: string
  description?: string
  source?: string
  url?: string
  thumbnailUrl?: string
  groupInvite?: GroupInvite
  location?: { lat: number; lng: number }
  raw?: unknown
}

export interface MultiForwardLocator {
  conversationId: string
  rootMessageId: string
  parentMessageId?: string
}

export interface Message {
  id: string
  sourceIds?: string[]
  conversationId: string
  senderId: string
  sender?: Pick<User, 'id' | 'numericId' | 'name' | 'alias' | 'avatar' | 'bot'>
  timestamp: number
  outgoing: boolean
  msgSeq?: string
  telegramMessageId?: number
  telegramReplyToMessageId?: number
  originRequestId?: string
  replyToId?: string
  serviceAction?: ServiceAction
  parts: (
    | TextPart
    | { type: 'markdown'; content: string }
    | { type: 'inline-keyboard'; keyboard: InlineKeyboard }
    | { type: 'media'; media: Media }
    | { type: 'sticker'; sticker: Sticker }
    | { type: 'multi-forward'; title: string; preview?: string; locator: MultiForwardLocator }
    | { type: 'card'; card: Card }
  )[]
  reactionContext?: ReactionState
}

export type RequestKind = 'friend' | 'group-join'
export type RequestStatus = 'pending' | 'accepted' | 'rejected'

export interface Request {
  id: string
  kind: RequestKind
  status: RequestStatus
  requester: { id: string; name?: string; level?: number; uin?: string }
  group?: { id: string; name?: string }
  message?: string
  timestamp?: string | number
  source?: 'doubt'
  reason?: string
}

export interface RequestPage {
  requests: Request[]
  nextCursor?: string
}

export interface PokeRequest {
  userId: string
  count?: number
}

export interface PokeResult {
  count: number
  message?: Message
}

export type Event =
  | { type: 'request'; request: Request }
  | { type: 'message'; conversation: Conversation; message: Message }
  | { type: 'message-edit'; eventId: string; conversation: Conversation; message: Message }
  | { type: 'message-delete'; eventId: string; conversation: Conversation; messageIds: string[]; timestamp: number }
  | {
    type: 'message-reactions'
    eventId: string
    conversation: Conversation
    target: { conversationId: string; messageId: string; targetId: string }
    context: ReactionState
    timestamp: number
  }
  | {
    type: 'call-signal'
    version: 1
    signal: 'incoming' | 'accept-requested' | 'refuse-requested' | 'logout-requested' | 'ended'
    media: 'voice' | 'unknown'
    callId: string
    conversation: Conversation
    timestamp: number
  }
  | {
    type: 'voice-transcript'
    eventId: string
    conversation: Conversation
    messageId: string
    transcript: string
    timestamp: number
  }
  | {
    type: 'read'
    conversation: Conversation
    upToMessageId: string
    unreadCount: number
    timestamp: number
  }

// Session._data crosses the SP gateway, unlike local Internal results.
export type Payload<T = Event> = T extends (infer U)[] ? Payload<U>[] : T extends object ? {
  [K in keyof T as K extends 'avatar' | 'avatarUrl' | 'lastMessage' | 'readInboxMaxMessage' | 'reference' | 'raw'
    ? never : T extends Media ? Exclude<K, 'preview' | 'locator'> : K]: Payload<T[K]>
} : T

export interface SendMedia {
  kind: 'image' | 'video' | 'file' | 'voice'
  name: string
  mimeType?: string
  size?: number
  md5?: string
  sha1?: string
  sha1Checkpoints?: string[]
  file10MMd5?: string
  width?: number
  height?: number
  duration?: number
  picSubType?: number
  thumbnail?: {
    size: number
    md5: string
    sha1: string
    width: number
    height: number
  }
}

export type PreparedMedia =
  | { kind: 'image'; fileUuid: string; msgInfo: string; compatQMsg?: string }
  | { kind: 'video'; fileUuid: string; msgInfo: string }
  | { kind: 'file'; fileUuid: string; fileHash?: string; exists: boolean; commandId: 71 | 95 }

export interface HighwayUpload {
  servers: { host: string; port: number }[]
  ticket: string
  extendInfo: string
  selfUin: string
  commandId: number
  sequenceStart: number
  blockSize: number
  fileSize: number
  fileMd5: string
}

export interface MediaUploadPlan {
  prepared: PreparedMedia
  highway?: HighwayUpload
  auxiliaryHighways?: {
    role: 'thumbnail'
    bytes?: string
    highway: HighwayUpload
  }[]
}

export type SendPart = TextPart | { type: 'media'; media: SendMedia; prepared?: PreparedMedia }

export interface SendManifest {
  conversationId: string
  text?: string
  textParts?: TextPart[]
  replyToId?: string
  replyToSequence?: string
  originRequestId?: string
  sticker?: StickerReference
  mediaFraming?: 'length-prefixed-v1'
  media?: SendMedia[]
  uploadedMedia?: PreparedMedia[]
  parts?: SendPart[]
}

export type FlashTransferFile =
  | { source: 'upload'; name: string; size: number }
  | { source: 'uploaded'; name: string; size: number; md5: string; sha1: string }
  | { source: 'qq-media'; name: string; size: number; locator: MediaLocator }

export interface FlashTransferManifest {
  name?: string
  files: FlashTransferFile[]
  framing: 'length-prefixed-v1'
}

export interface FlashTransferResult {
  fileSetId: string
  shareLink: string
  expiresAt?: number
}

export interface GroupJoinOption {
  addOption: number
  question: string
  answer: string
}

export interface GroupBulletins {
  groupCode: string
  lastModifyTime?: number
  unreadNum?: number
  feeds: {
    feedsId: string
    feedsType: number
    fromUid: string
    createTime: number
    modifyTime: number
    feedsFlag: number
    contents: { type: number; text?: string; picUrl?: string }[]
    text: string
  }[]
}

interface PageParams {
  cursor?: string
  limit?: number
}

interface ReactionParams {
  conversationId: string
  messageId: string
  messageSequence?: string
}

type Moderation =
  | { type: 'kick'; rejectAddRequest?: boolean; reason?: string }
  | { type: 'mute'; untilDate: number }
  | { type: 'unmute' }

declare module './internal.ts' {
  interface Internal {
    getStatus(): Promise<Status>
    getLoginStatus(): Promise<LoginStatus>
    refreshLoginQr(): Promise<LoginStatus>
    getUser(userId: string): Promise<User>
    getContacts(params?: PageParams): Promise<ContactPage>
    setUserBlocked(userId: string, data: { blocked: boolean }): Promise<{ ok: true; userId: string; blocked: boolean }>
    getRequests(params?: PageParams & { kind?: RequestKind }): Promise<RequestPage>
    resolveRequest(requestId: string, data: { action: 'accept' | 'reject' }): Promise<Request>

    getDialogs(params?: PageParams & { afterId?: string }): Promise<DialogPage>
    getConversation(conversationId: string): Promise<Conversation>
    resolveConversation(params: { kind: Conversation['kind']; id: string }): Promise<Conversation>
    getHistory(conversationId: string, params?: HistoryQuery): Promise<HistoryPage>
    getMembers(conversationId: string, params?: PageParams): Promise<MemberPage>
    setMemberRole(conversationId: string, userId: string, data: { role: 'administrator' | 'member' }): Promise<{
      ok: true
      conversationId: string
      userId: string
      role: 'administrator' | 'member'
    }>
    moderateMember(conversationId: string, userId: string, data: Moderation): Promise<{
      ok: true
      conversationId: string
      userId: string
      type: Moderation['type']
    }>
    sendPoke(conversationId: string, data: PokeRequest): Promise<PokeResult>
    setGroupMsgMask(peerUin: string, data: { msgMask: 0 | 1 | 2 | 3 | 4 }): Promise<{ ok: true; chatType: 2; peerUin: string; msgMask: number }>
    getGroupFiles(conversationId: string, params?: PageParams & { folderId?: string }): Promise<GroupFilePage>
    getGroupJoinOption(groupId: string): Promise<GroupJoinOption & { groupCode: string }>
    setGroupJoinOption(groupId: string, data: { addOption: number; question?: string; answer?: string }): Promise<{
      ok: true
      groupCode: string
      addOption: number
    }>
    acceptGroupInvite(data: GroupInvite): Promise<Record<string, never>>
    listGroupBulletins(groupId: string): Promise<GroupBulletins>
    publishGroupBulletin(groupId: string, data: { text: string; pinned?: 0 | 1 }): Promise<{ ok: true; groupCode: string }>
    deleteGroupBulletins(groupId: string, data: { feedsIds: string[] }): Promise<{ ok: true; groupCode: string; removed: string[] }>

    getMessage(data: { conversationId: string; messageId: string }): Promise<Message>
    deleteMessages(data: { conversationId: string; messageIds: string[]; forEveryone?: boolean }): Promise<{ ok: true }>
    markRead(data: { conversationId: string; messageId: string }): Promise<{ ok: true }>
    forwardMessages(data: {
      from: string
      to: string
      messageIds: string[]
      merged?: boolean
      originRequestId?: string
    }): Promise<{ messages: Message[] }>
    getMultiForwardMessages(data: MultiForwardLocator): Promise<{ messages: Message[] }>
    clickInlineKeyboardButton(data: {
      conversationId: string
      messageId: string
      messageSequence?: string
      botAppid: string
      buttonId: string
      callbackData?: string
    }): Promise<{ status: number; promptText: string; promptType: number; promptIcon: number }>
    transcribeVoice(data: MediaLocator): Promise<{ transcript: string }>
    getMessageReactions(params: ReactionParams): Promise<ReactionState>
    setMessageReactions(data: ReactionParams & { reactionKeys: string[] }): Promise<ReactionState>
    getMessageReactionActors(params: ReactionParams & { reactionKey?: string; offset?: string; limit?: number }): Promise<ReactionPage>
    getReactionCatalog(): Promise<ReactionContext>
    getReactionMeta(data: { reactionKey: string }): Promise<AssetMeta & { reactionKey: string }>
    getReactionAsset(data: { reactionKey: string }): Promise<Blob>

    getFaceCatalog(): Promise<{ faces: Face[] }>
    getStickerPacks(params?: PageParams): Promise<StickerPackPage>
    getStickerPack(packId: string): Promise<StickerPack>
    getSticker(stickerId: string): Promise<Sticker>
    getSavedStickers(params?: PageParams): Promise<SavedStickerPage>
    setSavedSticker(data: { reference: StickerReference; saved: boolean }): Promise<{ ok: true }>
    getStickerMeta(data: StickerReference): Promise<AssetMeta>
    prepareMediaUpload(data: { conversationId: string; media: SendMedia }): Promise<MediaUploadPlan>
    controlCall(data: { callId: string; operation: 'accept' | 'reject' | 'hangup' }): Promise<{ ok: true }>
  }
}

Internal.define({
  'status': { GET: 'getStatus' },
  'login/status': { GET: 'getLoginStatus' },
  'login/qrcode/refresh': { POST: 'refreshLoginQr' },
  'users/{user.id}': { GET: 'getUser' },
}, { timeout: 5000 })

Internal.define({
  'contacts': { GET: 'getContacts' },
  'users/{user.id}/block': { POST: 'setUserBlocked' },
  'requests': { GET: 'getRequests' },
  'requests/{request.id}/resolve': { POST: 'resolveRequest' },
  'dialogs': { GET: 'getDialogs' },
  'conversations/resolve': { GET: 'resolveConversation' },
  'conversations/{conversation.id}': { GET: 'getConversation' },
  'conversations/{conversation.id}/history': { GET: 'getHistory' },
  'conversations/{conversation.id}/members': { GET: 'getMembers' },
  'conversations/{conversation.id}/members/{user.id}/role': { POST: 'setMemberRole' },
  'conversations/{conversation.id}/members/{user.id}/moderate': { POST: 'moderateMember' },
  'conversations/{conversation.id}/pokes': { POST: 'sendPoke' },
  'conversations/2/{peer.uin}/notification-mask': { POST: 'setGroupMsgMask' },
  'conversations/{conversation.id}/group-files': { GET: 'getGroupFiles' },
  'groups/{group.id}/join-option': { GET: 'getGroupJoinOption', POST: 'setGroupJoinOption' },
  'group-invites/accept': { POST: 'acceptGroupInvite' },
  'groups/{group.id}/bulletin': { GET: 'listGroupBulletins', POST: 'publishGroupBulletin' },
  'groups/{group.id}/bulletin/delete': { POST: 'deleteGroupBulletins' },

  'messages/get': { POST: 'getMessage' },
  'messages/delete': { POST: 'deleteMessages' },
  'messages/read': { POST: 'markRead' },
  'messages/forward': { POST: 'forwardMessages' },
  'messages/multi-forward': { POST: 'getMultiForwardMessages' },
  'messages/inline-keyboard/click': { POST: 'clickInlineKeyboardButton' },
  'messages/voice/transcribe': { POST: 'transcribeVoice' },
  'messages/reactions': { GET: 'getMessageReactions', POST: 'setMessageReactions' },
  'messages/reactions/list': { GET: 'getMessageReactionActors' },
  'reactions/catalog': { GET: 'getReactionCatalog' },
  'reactions/meta': { POST: 'getReactionMeta' },
  'faces/catalog': { GET: 'getFaceCatalog' },
  'stickers/packs': { GET: 'getStickerPacks' },
  'stickers/packs/{pack.id}': { GET: 'getStickerPack' },
  'stickers/{sticker.id}': { GET: 'getSticker' },
  'stickers/saved': { GET: 'getSavedStickers', POST: 'setSavedSticker' },
  'stickers/meta': { POST: 'getStickerMeta' },
  'uploads/prepare': { POST: 'prepareMediaUpload' },
  'calls/control': { POST: 'controlCall' },
})

Internal.define({
  'reactions/asset': { POST: 'getReactionAsset' },
}, { responseType: 'blob' })
