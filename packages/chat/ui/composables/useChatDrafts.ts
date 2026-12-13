import type { ChannelSummary, ChatMessage, MessageCreateParams } from '../../shared/protocol.ts'
import { computed, ref, shallowReactive, type Ref } from 'vue'
import type { ChatSessionContext } from './useChatSession.ts'

interface DraftFile { file: File }
interface DraftReply { id: string, author: string, preview: string }
interface ChatDraft { text: { content: string }, files: readonly DraftFile[], reply?: DraftReply }

const emptyText = { content: '' }
const emptyFiles: readonly DraftFile[] = []

export function useChatDrafts({ actionError, isDisposed }: ChatSessionContext,
  selectedId: Ref<string | undefined>, selected: Ref<ChannelSummary | undefined>, ready: () => boolean,
  sendOutgoing: (params: MessageCreateParams, selfId: string, submitted: () => void) => Promise<void>) {
  const drafts = shallowReactive(new Map<string, ChatDraft>())
  const currentDraft = computed(() => selectedId.value ? drafts.get(selectedId.value) : undefined)
  const draft = computed({
    get: () => currentDraft.value?.text.content ?? '',
    set: (content: string) => {
      if (selectedId.value) updateDraft(selectedId.value, { text: { content } })
    },
  })
  const currentFiles = computed(() => currentDraft.value?.files ?? emptyFiles)
  const attachments = computed(() => currentFiles.value.map(({ file }) => file))
  const reply = computed(() => currentDraft.value?.reply)
  const sending = ref(false)

  function updateDraft(conversation_id: string, changes: Partial<ChatDraft>) {
    const current = drafts.get(conversation_id)
    const next: ChatDraft = { text: current?.text ?? emptyText, files: current?.files ?? emptyFiles, reply: current?.reply, ...changes }
    if (next.text.content || next.files.length || next.reply) drafts.set(conversation_id, next)
    else drafts.delete(conversation_id)
  }

  function addFiles(files: File[]) {
    const conversation_id = selectedId.value
    if (conversation_id && files.length) updateDraft(conversation_id, {
      files: [...currentFiles.value, ...files.map(file => ({ file }))],
    })
  }

  function removeFile(index: number) {
    if (selectedId.value) updateDraft(selectedId.value, { files: currentFiles.value.filter((_, i) => i !== index) })
  }

  function replyToMessage(message: ChatMessage, preview: string) {
    if (selectedId.value) updateDraft(selectedId.value, { reply: { id: message.id, author: message.user.name || message.user.id, preview } })
  }

  function clearReply() {
    if (selectedId.value) updateDraft(selectedId.value, { reply: undefined })
  }

  async function send() {
    const channel = selected.value
    const snapshot = channel && drafts.get(channel.conversation_id)
    if (!channel || !snapshot || !ready() || sending.value ||
        (!snapshot.text.content.trim() && !snapshot.files.length)) return
    const { conversation_id, self_id } = channel
    const { text, files, reply } = snapshot
    sending.value = true
    actionError.value = ''
    try {
      const attachments = files.length ? await Promise.all(files.map(async ({ file }) => ({
        name: file.name, mime_type: file.type || 'application/octet-stream', data: await file.arrayBuffer(),
      }))) : undefined
      if (isDisposed()) return
      await sendOutgoing({
        conversation_id, content: text.content, ...(reply && { reply_to: reply.id }), ...(attachments && { attachments }),
      }, self_id, () => {
        const current = drafts.get(conversation_id)
        // Remove only the portions of the draft this send captured, not later edits or re-added files.
        if (current) updateDraft(conversation_id, {
          text: current.text === text ? emptyText : current.text,
          files: files.length ? current.files.filter(file => !files.includes(file)) : current.files,
          reply: current.reply === reply ? undefined : current.reply,
        })
      })
    } catch (cause) {
      if (!isDisposed() && conversation_id === selectedId.value) actionError.value = String(cause)
    } finally {
      sending.value = false
    }
  }

  return { draft, attachments, reply, sending, addFiles, removeFile, replyToMessage, clearReply, send }
}
