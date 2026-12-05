# Chat workspace integration contract

`public/chat-workspace.js` exports `mountChatWorkspace(container, options)`. It builds the chat-first screen without creating analysis or composition claims of its own. The host is responsible for selecting Chat versus Studio and for project persistence.

```js
const chat = mountChatWorkspace(document.querySelector('#chatRoot'), {
  api: chatApi,
  onOpenStudio: ({ projectId, revision }) => openStudio({ projectId, revision }),
  onConversationChange: (conversationId) => updateUrl(conversationId),
  onSelectVersion: (revision) => selectRevision(revision),
});
```

The injected `api` has these methods:

| Method | Contract |
| --- | --- |
| `listConversations()` | `Promise<{items: Conversation[]}>` (an array is also accepted) |
| `createConversation()` | `Promise<{conversation: Conversation}>` (a conversation is also accepted) |
| `loadConversation(id)` | `Promise<{conversation, messages, tasks}>` |
| `uploadAsset(file)` | `Promise<{asset: {id}}>` (or `{id}`) after the host's authorized `/api/assets` upload |
| `sendMessage(id, payload)` | `Promise<{message?, task?}>`; payload carries text, uploaded `assetIds`, `allowExternalProcessing` and `idempotencyKey` |
| `subscribe(id, onUpdate)` | Optional polling/SSE subscription. Call `onUpdate({task})`, `onUpdate({message})`, or `onUpdate({task: {status:'completed', result}})` and return an unsubscribe function. |
| `cancelTask(taskId)` | Optional durable task cancellation callback |

Expected task fields are `id`, `status`, `progress`, `phase` or `stage`, `message`, and `result`. A completed result may expose `message` or `{text, artifact, cueSheet}`. Artifact fields used by the view are `title`, `duration`, `videoUrl`, `audioUrl`, `projectId`, `revision`, `versionLabel`, `alternatives`, and `exports`. Cue sheet rows use `start`, `label`/`moment`, and `treatment`/`style`. Missing outputs are not replaced with placeholder results.

For uploaded scene playback, the artifact should use a browser-readable video asset URL. A separate `audioUrl` is synchronized to the video playhead for combined preview. The scene-only button preserves the original video audio; score-only plays the rendered BGM. This is preview playback: any dialogue separation or ducked mix must be supplied as a real rendered output by the backend.

The upload consent checkbox starts off. `allowExternalProcessing` remains false until the user explicitly checks it. Local processing can proceed without this opt-in.

Load `/chat-workspace.css` from the host document. The caller should preserve the mounted view when toggling Studio if it wants to retain its playback and conversation state; otherwise use `getState()` before destroying and re-mount with the selected conversation.
