import { author, type ConversationTarget } from '../../shared/protocol.ts'
import type { Universal } from '@satoriapp/protocol'
import { computed, onScopeDispose, shallowReactive, type Ref } from 'vue'
import type { ChatSessionContext } from './useChatSession.ts'

interface DraftReply { id: string, author: string, preview: string }
interface ChatDraft { text: string, files: readonly File[], reply?: DraftReply }
export interface Submission { id: symbol, conversationId: string, snapshot: ChatDraft, error?: string }

const emptyFiles: readonly File[] = []

export function useChatDrafts({ im, actionError, isDisposed }: ChatSessionContext,
  selectedId: Ref<string | undefined>, target: () => ConversationTarget | undefined, ready: () => boolean, revealLatest: () => void) {
  const drafts = shallowReactive(new Map<string, ChatDraft>())
  const currentDraft = computed(() => selectedId.value ? drafts.get(selectedId.value) : undefined)
  const draft = computed({
    get: () => currentDraft.value?.text ?? '',
    set: (text: string) => {
      if (selectedId.value) updateDraft(selectedId.value, { text })
    },
  })
  const attachments = computed(() => currentDraft.value?.files ?? emptyFiles)
  const reply = computed(() => currentDraft.value?.reply)
  const operations = shallowReactive(new Map<symbol, Submission>())
  const active = new Map<symbol, { cancel(): void }>()
  const submissions = computed(() => {
    const visible: Submission[] = []
    for (const operation of operations.values()) if (operation.conversationId === selectedId.value) visible.push(operation)
    return visible
  })
  onScopeDispose(() => { for (const call of active.values()) call.cancel() })

  function updateDraft(conversation_id: string, changes: Partial<ChatDraft>) {
    const current = drafts.get(conversation_id)
    const next: ChatDraft = { text: current?.text ?? '', files: current?.files ?? emptyFiles, reply: current?.reply, ...changes }
    if (next.text || next.files.length || next.reply) drafts.set(conversation_id, next)
    else drafts.delete(conversation_id)
  }

  function addFiles(files: File[]) {
    const conversation_id = selectedId.value
    if (conversation_id && files.length) updateDraft(conversation_id, {
      files: [...attachments.value, ...files],
    })
  }

  function removeFile(index: number) {
    if (selectedId.value) updateDraft(selectedId.value, { files: attachments.value.filter((_, i) => i !== index) })
  }

  function replyToMessage(message: Universal.Message, preview: string) {
    if (!selectedId.value || message.id === undefined) return
    updateDraft(selectedId.value, { reply: { id: message.id, author: author(message), preview } })
  }

  function clearReply() {
    if (selectedId.value) updateDraft(selectedId.value, { reply: undefined })
  }

  function send() {
    const id = selectedId.value
    const snapshot = id && drafts.get(id)
    const address = target()
    if (!id || !snapshot || !address || !ready() || (!snapshot.text.trim() && !snapshot.files.length)) return
    if (operations.size >= 100) {
      actionError.value = 'Wait for sends to complete or dismiss unsuccessful sends before sending more.'
      return
    }
    // Ownership of this snapshot transfers to the operation immediately. Later
    // edits belong to a fresh draft, regardless of when the call completes.
    drafts.delete(id)
    void submit(id, address, snapshot)
  }

  function retrySend(id: symbol) {
    const failure = operations.get(id)
    const address = target()
    if (!failure || failure.error === undefined || !address || !ready() || selectedId.value !== failure.conversationId) return
    operations.delete(id)
    void submit(failure.conversationId, address, failure.snapshot)
  }

  function dismissSend(id: symbol) {
    if (operations.get(id)?.error !== undefined) operations.delete(id)
  }

  async function submit(conversationId: string, { login, channel }: ConversationTarget, snapshot: ChatDraft) {
    const operation = { id: Symbol(), conversationId, snapshot }
    operations.set(operation.id, operation)
    revealLatest()
    const { text, files, reply } = snapshot
    actionError.value = ''
    try {
      const attachments = files.length ? await Promise.all(files.map(async file => ({
        name: file.name, type: file.type, data: await file.arrayBuffer(),
      }))) : undefined
      if (isDisposed()) return
      const call = im.login(login).createMessage(channel.id, text, reply?.id, attachments)
      active.set(operation.id, call)
      await call
      operations.delete(operation.id)
    } catch (cause) {
      if (!isDisposed()) {
        const error = cause instanceof Error ? cause.message : String(cause)
        operations.set(operation.id, { ...operation, error })
      }
    } finally {
      active.delete(operation.id)
    }
  }

  return { draft, attachments, reply, submissions, addFiles, removeFile, replyToMessage, clearReply, send, retrySend, dismissSend }
}
