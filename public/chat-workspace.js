const escapeText = (value = "") => String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);

const formatTime = (seconds) => {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value < 0) return "–:––";
  const minutes = Math.floor(value / 60);
  return `${minutes}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
};

export function classifyChatFile(file) {
  const type=String(file?.type??'').toLowerCase(),name=String(file?.name??'').toLowerCase();
  if(type.startsWith('video/')||/\.(mp4|mov|m4v|webm|mkv)$/.test(name))return 'video';
  if(type.startsWith('audio/')||/\.(wav|mp3|m4a|aac|flac|ogg|opus|aiff?)$/.test(name))return 'audio';
  if(/\.(mid|midi)$/.test(name)||type==='audio/midi')return 'midi';
  return null;
}

export function taskProgressPercent(task) {
  const raw=task?.progress;
  const value=typeof raw==='number'?raw:(Number(raw?.percent??raw?.percentage??(Number.isFinite(raw?.completed)?raw.completed*100:NaN)));
  if(!Number.isFinite(value))return 0;
  return Math.max(0,Math.min(100,value<=1?value*100:value));
}

export function suggestedConversationTitle(text='') {
  const normalized=String(text).replace(/\s+/g,' ').trim();
  if(!normalized)return 'New composition';
  const sentence=normalized.split(/(?<=[.!?])\s+/)[0].replace(/[.!?]+$/,'').trim();
  return sentence.length>44?`${sentence.slice(0,41).trimEnd()}…`:sentence;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function artifactCard(item, callbacks) {
  const card = element("article", "chat-artifact");
  card.dataset.projectId = item.projectId || "";
  card.dataset.revision = item.revision ?? "";
  const header = element("div", "chat-artifact__header");
  const title = element("div", "chat-artifact__title");
  title.append(element("span", "chat-artifact__mark", "♫"), element("strong", "", item.title || "CineScore audio"));
  if (item.duration != null) title.append(element("span", "chat-muted", formatTime(item.duration)));
  header.append(title);
  if (item.versionLabel) header.append(element("span", "chat-version", item.versionLabel));
  card.append(header);

  if (item.videoUrl) {
    const video = element("video", "chat-video");
    video.src = item.videoUrl;
    video.controls = true;
    video.preload = "metadata";
    video.playsInline = true;
    video.setAttribute("aria-label", "Uploaded scene playback");
    card.append(video);
    const transport = element("div", "chat-sync-controls");
    const playCombined = element("button", "chat-button chat-button--small", "▶ Play scene + score");
    const originalOnly = element("button", "chat-button chat-button--small", "Scene audio");
    const scoreOnly = element("button", "chat-button chat-button--small", "Score only");
    const score = item.audioUrl ? element("audio", "chat-score-audio") : null;
    if (score) { score.src = item.audioUrl; score.volume = 0.8; score.preload = "metadata"; score.setAttribute("aria-label", "Generated score audio"); }
    const scoreVolume = element("input", "chat-volume");
    scoreVolume.type = "range"; scoreVolume.min = "0"; scoreVolume.max = "1"; scoreVolume.step = "0.01"; scoreVolume.value = "0.8"; scoreVolume.setAttribute("aria-label", "Score volume");
    const volumeLabel = element("label", "chat-volume-label", "Score"); volumeLabel.append(scoreVolume);
    const stop = () => { video.pause(); score?.pause(); };
    playCombined.addEventListener("click", async () => {
      if (!score) { await video.play(); return; }
      score.currentTime = video.currentTime;
      await Promise.allSettled([video.play(), score.play()]);
    });
    originalOnly.addEventListener("click", async () => { stop(); await video.play(); });
    scoreOnly.addEventListener("click", async () => { stop(); if (score) await score.play(); });
    video.addEventListener("play", () => { if (!score || score.paused) return; score.currentTime = video.currentTime; });
    video.addEventListener("seeking", () => { if (score && !score.paused) score.currentTime = video.currentTime; });
    video.addEventListener("timeupdate", () => {
      if (score && !score.paused && Math.abs(score.currentTime - video.currentTime) > 0.35) score.currentTime = video.currentTime;
    });
    video.addEventListener("pause", () => { if (score && !video.ended) score.pause(); });
    video.addEventListener("ended", stop);
    let selectedRms=item.loudnessRms??null;
    const variants=[{label:item.versionLabel||"Current version",revision:item.revision,audioUrl:item.audioUrl,rms:item.loudnessRms},...(item.alternatives||[])];
    const knownRms=variants.map(version=>version.rms).filter(value=>Number.isFinite(value)&&value>0);
    const referenceRms=knownRms.length?Math.exp(knownRms.reduce((sum,value)=>sum+Math.log(value),0)/knownRms.length):null;
    const scoreLevel=()=>{const match=selectedRms&&referenceRms?Math.max(.25,Math.min(4,referenceRms/selectedRms)):1;return Math.max(0,Math.min(1,Number(scoreVolume.value)*match));};
    if(score)score.volume=scoreLevel();
    scoreVolume.addEventListener("input", () => { if (score) score.volume = scoreLevel(); });
    card.__scoreVersion=version=>{
      if(!score||!version.audioUrl)return;const wasPlaying=!score.paused;
      score.pause();score.src=version.audioUrl;selectedRms=version.rms??null;score.volume=scoreLevel();score.load();
      const sync=()=>{if(video&&Number.isFinite(video.currentTime))try{score.currentTime=video.currentTime;}catch{}};
      score.addEventListener("loadedmetadata",sync,{once:true});sync();if(wasPlaying)score.play().catch(()=>{});
    };
    transport.append(playCombined, originalOnly, scoreOnly, volumeLabel);
    card.append(transport);
  } else if (item.audioUrl) {
    const audio = element("audio", "chat-audio"); audio.src = item.audioUrl; audio.controls = true; audio.preload = "metadata"; audio.setAttribute("aria-label", "Generated score playback"); card.append(audio);
  }

  if(Array.isArray(item.sampleMappings)&&item.sampleMappings.length){
    const panel=element("details","chat-cues"),summary=element("summary","","Choose instruments from your sample library");panel.append(summary);
    for(const mapping of item.sampleMappings){
      const heading=element("div","chat-cue-row",`${mapping.trackName} · ${mapping.noteCount} notes`);panel.append(heading);
      if(!mapping.recommendations?.length){panel.append(element("div","chat-muted","No compatible indexed samples were found for this track."));continue;}
      for(const recommendation of mapping.recommendations.slice(0,3)){
        const row=element("div","chat-sample-choice"),label=element("span","",`${recommendation.name} · ${Math.round(recommendation.score*100)}% match`);
        const choose=element("button","chat-button chat-button--small",recommendation.assetId?"Map sample":"Import and map");choose.type="button";
        choose.addEventListener("click",()=>callbacks.onMapSample?.({taskId:item.taskId,trackId:mapping.trackId,contentId:recommendation.contentId}));row.append(label,choose);panel.append(row);
      }
    }
    card.append(panel);
  }

  if (Array.isArray(item.alternatives) && item.alternatives.length > 1) {
    const compare = element("div", "chat-compare");
    compare.append(element("span", "chat-muted", "Versions"));
    for (const version of item.alternatives) {
      const button = element("button", "chat-button chat-button--small", version.label || `Version ${version.revision ?? ""}`);
      button.type = "button";
      button.addEventListener("click", () => {card.__scoreVersion?.(version);callbacks.onSelectVersion?.(version);});
      compare.append(button);
    }
    card.append(compare);
  }

  const actions = element("div", "chat-artifact__actions");
  if (item.taskId && callbacks.onApplyScore) {
    const apply = element("button", "chat-button chat-button--primary", "Apply score to Studio");
    apply.type = "button";
    apply.addEventListener("click", () => callbacks.onApplyScore({ taskId:item.taskId, taskKind:item.taskKind, revision:item.revision, projectId:item.projectId }));
    actions.append(apply);
  }
  if (item.projectId) {
    const studio = element("button", "chat-button chat-button--primary", "Open in Studio ↗");
    studio.type = "button";
    studio.addEventListener("click", () => callbacks.onOpenStudio?.({ projectId: item.projectId, revision: item.revision }));
    actions.append(studio);
  }
  for (const output of item.exports || []) {
    if(output.method==='film-task-export'){
      const button=element('button','chat-button chat-button--small',output.label||`Download ${output.format||'audio'}`);button.type='button';
      button.addEventListener('click',async()=>{const label=button.textContent;button.disabled=true;button.textContent='Rendering…';try{await callbacks.onExport?.({taskId:item.taskId,format:output.format,mode:output.mode??'music',filename:output.filename});}finally{button.disabled=false;button.textContent=label;}});actions.append(button);continue;
    }
    if (!output.url) continue;
    const link = element("a", "chat-button chat-button--small", output.label || `Download ${output.format || "audio"}`);
    link.href = output.url; link.download = output.filename || "";
    actions.append(link);
  }
  if (actions.childElementCount) card.append(actions);
  return card;
}

/** Mount a chat-first composition workspace. No provider or cue-sheet claims are synthesized here. */
export function mountChatWorkspace(container, { api, onOpenStudio, onExport, onConversationChange, onSelectVersion, onApplyScore } = {}) {
  if (!container || !api) throw new TypeError("A container and chat API adapter are required");
  const callbacks = { onOpenStudio, onExport, onSelectVersion, onApplyScore,
    onMapSample:async selection=>{try{await api.mapSample?.(selection.taskId,selection.trackId,selection.contentId);if(state.conversationId)await openConversation(state.conversationId);}catch(error){const note=element("span","chat-muted",error.message);container.append(note);}} };
  const state = { conversations: [], conversationId: null, messages: [], files: [], task: null, unsubscribe: null, previewUrls:new WeakMap(), displayedTaskMessages:new Set() };
  container.replaceChildren();
  container.classList.add("chat-workspace");
  const sidebar = element("aside", "chat-sidebar");
  const brand = element("div", "chat-sidebar__brand"); brand.append(element("span", "chat-brand-mark", "◈"), element("strong", "", "CineScore"));
  const create = element("button", "chat-new", "+  New composition"); create.type = "button";
  const list = element("nav", "chat-conversations"); list.setAttribute("aria-label", "Conversations");
  const sidebarFoot = element("div", "chat-sidebar__foot", "Your scenes and scores stay in your projects");
  sidebar.append(brand, create, element("div", "chat-list-label", "RECENT"), list, sidebarFoot);

  const main = element("section", "chat-main");
  const top = element("header", "chat-topbar");
  const spaceLabel = element("div", "chat-workspace-label"); spaceLabel.append(element("span", "chat-status-dot"), element("span", "", "CHAT"));
  const mobileNew = element("button", "chat-button chat-button--small chat-mobile-new", "+ New"); mobileNew.type = "button";
  mobileNew.addEventListener("click", () => create.click());
  const studioButton = element("button", "chat-button chat-button--small", "Open Studio"); studioButton.type = "button";
  studioButton.addEventListener("click", () => { const artifact=state.task?.result?.artifact;onOpenStudio?.({ projectId:artifact?.projectId, revision:artifact?.revision }); });
  const topActions = element("div", "chat-topbar__actions"); topActions.append(mobileNew, studioButton);
  top.append(spaceLabel, topActions);
  const feed = element("div", "chat-feed"); feed.setAttribute("aria-live", "polite"); feed.setAttribute("aria-label", "Conversation");
  const welcome = element("div", "chat-welcome");
  welcome.append(element("div", "chat-welcome__eyebrow", "CINEMATIC MUSIC, MADE WITH YOU"), element("h1", "", "What should this scene feel like?"), element("p", "", "Describe the music, or drop in a scene and let CineScore help shape its score."));
  const suggestions = element("div", "chat-suggestions");
  for (const prompt of ["Make a mass BGM for this scene", "Give the hero entrance a bigger lift", "Build suspense, then hit hard at the reveal"]) {
    const suggestion = element("button", "chat-suggestion", prompt); suggestion.type = "button";
    suggestion.addEventListener("click", () => { composer.value = prompt; composer.focus(); });
    suggestions.append(suggestion);
  }
  welcome.append(suggestions); feed.append(welcome);
  const progressRegion = element("div", "chat-progress"); progressRegion.setAttribute("role", "status"); progressRegion.hidden = true;
  const composerWrap = element("div", "chat-composer-wrap");
  const attachmentTray = element("div", "chat-attachments");
  const composerBox = element("form", "chat-composer");
  const composer = element("textarea", "chat-composer__input"); composer.rows = 2; composer.placeholder = "Describe the music you hear in your head…"; composer.setAttribute("aria-label", "Message CineScore");
  const fileInput = element("input", "chat-file-input"); fileInput.type = "file"; fileInput.multiple = true; fileInput.accept = "video/*,audio/*,.mid,.midi"; fileInput.setAttribute("aria-label", "Attach a video, reference audio, or MIDI");
  const controls = element("div", "chat-composer__controls");
  const attach = element("button", "chat-button chat-attach", "＋  Add scene or audio"); attach.type = "button"; attach.addEventListener("click", () => fileInput.click());
  const consent = element("label", "chat-consent");
  const consentInput = element("input"); consentInput.type = "checkbox"; consentInput.checked = false;
  consent.append(consentInput, document.createTextNode("Allow external AI analysis of this media"));
  const send = element("button", "chat-send", "Compose  ↑"); send.type = "submit";
  controls.append(attach, fileInput, consent, send);
  composerBox.append(composer, controls);
  composerWrap.append(attachmentTray, composerBox, element("p", "chat-privacy-note", "Videos are analyzed locally where possible. External analysis requires your consent."));
  main.append(top, feed, progressRegion, composerWrap);
  container.append(sidebar, main);

  const scrollFeed = () => { feed.scrollTop = feed.scrollHeight; };
  const renderMessages = () => {
    feed.replaceChildren();
    if (!state.messages.length) { feed.append(welcome); welcome.hidden = false; return; }
    welcome.hidden = true;
    for (const message of state.messages) {
      const row = element("article", `chat-message chat-message--${message.role === "user" ? "user" : "assistant"}`);
      const body = element("div", "chat-message__body");
      if (message.text) body.append(element("p", "", message.text));
      if (Array.isArray(message.attachments)) for (const attachment of message.attachments) body.append(element("span", "chat-inline-file", `${attachment.kind === "video" ? "▣" : attachment.kind === "audio" ? "♫" : "▤"} ${attachment.name || "Attached media"}`));
      row.append(element("span", "chat-message__avatar", message.role === "user" ? "Y" : "◈"), body);
      if (message.artifact) row.append(artifactCard(message.artifact, callbacks));
      if (message.changeSet?.changes?.length) {
        const changes=element("details","chat-cues");changes.append(element("summary","","Inspect AI changes"));
        for(const change of message.changeSet.changes){
          const range=change.timeRange?`${formatTime(change.timeRange.start)}–${formatTime(change.timeRange.end)}`:"whole cue";
          changes.append(element("div","chat-cue-row",`${range} · ${change.trackName||"Arrangement"} · ${change.operation} · ${change.affectedNotes} note(s)`));
        }
        if(message.changeSet.preservedTrackIds?.length)changes.append(element("div","chat-muted",`Preserved ${message.changeSet.preservedTrackIds.length} melody track(s)`));
        row.append(changes);
      }
      if (message.cueSheet?.cues?.length) {
        const cues = element("details", "chat-cues"); cues.append(element("summary", "", "View cue sheet"));
        const editable=message.taskId&&message.artifact?.taskKind==="film"&&api.saveCueSheet,edited=[];
        for (const cue of message.cueSheet.cues) {
          if(!editable){cues.append(element("div", "chat-cue-row", `${formatTime(cue.start??cue.timeSeconds)}  ${cue.label||cue.title||cue.moment||"Cue"} · ${cue.treatment||cue.musicalIntent?.suggestion||cue.style||""}`));continue;}
          const row=element("div","chat-cue-edit-row"),time=element("input","chat-cue-time"),label=element("input","chat-cue-label");
          time.type="number";time.min="0";time.max=String(message.artifact.duration??3600);time.step="0.01";time.value=String(cue.start??cue.timeSeconds??0);time.setAttribute("aria-label",`Cue time for ${cue.label||cue.title||"score cue"}`);
          label.type="text";label.maxLength=120;label.value=cue.label??cue.title??"Cue";label.setAttribute("aria-label",`Cue label at ${time.value} seconds`);
          row.append(time,label,element("span","chat-muted",cue.source??cue.treatment??"editable cue"));cues.append(row);edited.push({id:cue.id,time,label});
        }
        if(editable){const save=element("button","chat-button chat-button--small","Save cue edits");save.type="button";save.addEventListener("click",async()=>{save.disabled=true;try{await api.saveCueSheet(message.taskId,edited.map(item=>({id:item.id,start:Number(item.time.value),label:item.label.value})));await openConversation(state.conversationId);}catch(error){save.disabled=false;const note=element("span","chat-muted",error.message);cues.append(note);}});cues.append(save);}
        body.append(cues);
      }
      feed.append(row);
    }
    scrollFeed();
  };
  const renderConversations = () => {
    list.replaceChildren();
    for (const conversation of state.conversations) {
      const button = element("button", `chat-conversation${conversation.id === state.conversationId ? " is-active" : ""}`, conversation.title || "New composition");
      button.type = "button"; button.addEventListener("click", () => openConversation(conversation.id)); list.append(button);
    }
  };
  const renderFiles = () => {
    attachmentTray.replaceChildren();
    state.files.forEach((file, index) => {
      const kind=classifyChatFile(file),chip = element("div", "chat-file-chip");
      const heading=element('div','chat-file-chip__heading',`${kind==='video'?'▣':kind==='audio'?'♫':'▤'} ${file.name}`);
      const remove = element("button", "chat-file-remove", "×"); remove.type = "button"; remove.setAttribute("aria-label", `Remove ${file.name}`); remove.addEventListener("click", () => { const [removed]=state.files.splice(index, 1);const url=state.previewUrls.get(removed);if(url)URL.revokeObjectURL(url);state.previewUrls.delete(removed);renderFiles(); });
      chip.append(heading,remove);
      if(kind==='video'||kind==='audio'){
        let url=state.previewUrls.get(file);if(!url){url=URL.createObjectURL(file);state.previewUrls.set(file,url);}
        const preview=element(kind==='video'?'video':'audio','chat-upload-preview');preview.src=url;preview.preload='metadata';
        if(kind==='video'){preview.muted=true;preview.playsInline=true;preview.controls=true;preview.setAttribute('aria-label',`Preview ${file.name}`);}
        else {preview.controls=true;preview.setAttribute('aria-label',`Preview ${file.name}`);}
        chip.append(preview);
      }
      attachmentTray.append(chip);
    });
    attachmentTray.hidden = !state.files.length;
  };
  const renderTask = (task) => {
    state.task = task;
    if (!task) { progressRegion.hidden = true; progressRegion.replaceChildren(); return; }
    progressRegion.hidden = false; progressRegion.replaceChildren();
    const title = element("strong", "", task.title || task.stageLabel || "Working on your score");
    const detail = element("span", "chat-muted", task.message || task.stage || task.status || "Task update");
    const progress = element("progress", "chat-progress__bar"); progress.max = 100; progress.value = taskProgressPercent(task);
    const header = element("div", "chat-progress__header"); header.append(title, element("span", "chat-muted", `${Math.round(progress.value)}%`));
    progressRegion.append(header, progress, detail);
    if (["queued", "running", "cancelling"].includes(task.status) && api.cancelTask) {
      const cancel = element("button", "chat-button chat-button--small", "Cancel"); cancel.type = "button"; cancel.addEventListener("click", () => api.cancelTask(task.id)); progressRegion.append(cancel);
    }
  };
  async function openConversation(id) {
    state.unsubscribe?.(); state.unsubscribe = null;
    const loaded = await api.loadConversation(id);
    const conversation = loaded.conversation || loaded;
    state.conversationId = conversation.id || id; state.messages = loaded.messages || conversation.messages || [];
    state.displayedTaskMessages=new Set(state.messages.filter(message=>message.taskId&&message.role==='assistant').map(message=>message.taskId));
    const known=state.conversations.find(item=>item.id===state.conversationId);
    if(known&&conversation.title)known.title=conversation.title;
    if(known&&(!known.title||known.title==='New composition')){
      const firstPrompt=state.messages.find(message=>message.role==='user'&&message.text)?.text;
      if(firstPrompt)known.title=suggestedConversationTitle(firstPrompt);
    }
    state.task = loaded.task || (loaded.tasks || []).find((task) => ["queued", "running", "cancelling"].includes(task.status)) || null;
    renderConversations(); renderMessages(); renderTask(state.task); onConversationChange?.(conversation.id);
    state.unsubscribe = api.subscribe?.(state.conversationId, (event) => {
      if (event.type === "task" || event.task || event.status) {
        const task = event.task || event;
        renderTask(task);
        const result = task.result;
        if (task.status === "completed" && result?.message&&!state.displayedTaskMessages.has(task.id)) { state.displayedTaskMessages.add(task.id);state.messages.push({...result.message,taskId:task.id}); renderMessages(); }
        else if (task.status === "completed" && (result?.artifact || result?.cueSheet || result?.text)) {
          if(!state.displayedTaskMessages.has(task.id)){state.displayedTaskMessages.add(task.id);state.messages.push({ role: "assistant",taskId:task.id,text: result.text || "Your scene analysis and score are ready.", artifact: result.artifact, cueSheet: result.cueSheet }); renderMessages();}
        }
      }
      if ((event.type === "artifact" || event.type === "message") && event.message) {
        const message=event.message;
        if(message.role==='assistant'&&message.taskId&&state.displayedTaskMessages.has(message.taskId))return;
        if(message.role==='assistant'&&message.taskId)state.displayedTaskMessages.add(message.taskId);
        state.messages.push(message); renderMessages();
      }
    }) || null;
  }
  create.addEventListener("click", async () => {
    const created = await api.createConversation(); const conversation = created.conversation || created;
    state.conversations.unshift(conversation); await openConversation(conversation.id);
  });
  const addFiles=(incoming)=>{
    const rejected=[],accepted=[];
    for(const file of incoming){
      if(!classifyChatFile(file)){rejected.push(file.name);continue;}
      if(file.size>512*1024*1024){rejected.push(`${file.name} (over 512 MB)`);continue;}
      if(state.files.length>=8){rejected.push(`${file.name} (8 attachments max)`);continue;}
      if(state.files.some(item=>item.name===file.name&&item.size===file.size&&item.lastModified===file.lastModified))continue;
      state.files.push(file);accepted.push(file);
    }
    renderFiles();
    if(rejected.length){const note=element('span','chat-muted',`Could not add ${rejected.slice(0,3).join(', ')}${rejected.length>3?' and more':''}. Add video, audio, or MIDI files up to 512 MB each.`);attachmentTray.append(note);attachmentTray.hidden=false;}
    return accepted;
  };
  fileInput.addEventListener("change", () => { addFiles(Array.from(fileInput.files || [])); fileInput.value = ""; });
  let dragDepth=0;
  main.addEventListener('dragenter',event=>{if(!event.dataTransfer?.types?.includes('Files'))return;event.preventDefault();dragDepth++;composerWrap.classList.add('is-drop-target');});
  main.addEventListener('dragover',event=>{if(event.dataTransfer?.types?.includes('Files'))event.preventDefault();});
  main.addEventListener('dragleave',event=>{if(!event.dataTransfer?.types?.includes('Files'))return;dragDepth=Math.max(0,dragDepth-1);if(!dragDepth)composerWrap.classList.remove('is-drop-target');});
  main.addEventListener('drop',event=>{if(!event.dataTransfer?.files?.length)return;event.preventDefault();dragDepth=0;composerWrap.classList.remove('is-drop-target');addFiles(Array.from(event.dataTransfer.files));});
  composer.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); composerBox.requestSubmit(); } });
  composerBox.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = composer.value.trim();
    if (!text && !state.files.length) return;
    if (!state.conversationId) {
      const created = await api.createConversation(); const conversation = created.conversation || created; state.conversations.unshift(conversation); state.conversationId = conversation.id; renderConversations(); onConversationChange?.(conversation.id);
    }
    const files = [...state.files];
    const userMessage = { role: "user", text, attachments: files.map((file) => ({ name: file.name, kind: classifyChatFile(file) })) };
    const conversation=state.conversations.find(item=>item.id===state.conversationId);
    if(conversation&&(!conversation.title||conversation.title==='New composition')&&text){conversation.title=suggestedConversationTitle(text);renderConversations();}
    state.messages.push(userMessage); renderMessages(); send.disabled = true;attach.disabled=true;composer.disabled=true;
    try {
      const assetIds = [];
      for (const [index,file] of files.entries()) {
        renderTask({status:'running',progress:0,title:'Adding your media',message:`Uploading ${file.name} · ${index+1} of ${files.length}`});
        const uploaded = await api.uploadAsset(file);
        assetIds.push(uploaded.asset?.id || uploaded.id || uploaded.assetId);
      }
      renderTask({status:'queued',progress:0,title:'Starting composition',message:'Your media is ready. Preparing the score task.'});
      const response = await api.sendMessage(state.conversationId, { text, assetIds: assetIds.filter(Boolean), allowExternalProcessing: consentInput.checked, idempotencyKey: crypto.randomUUID?.() });
      for(const file of files){const url=state.previewUrls.get(file);if(url)URL.revokeObjectURL(url);state.previewUrls.delete(file);}
      state.files=state.files.filter(file=>!files.includes(file));renderFiles();composer.value='';
      if(response?.conversation?.title){const conversation=state.conversations.find(item=>item.id===state.conversationId);if(conversation)conversation.title=response.conversation.title;renderConversations();}
      if (response?.task) renderTask(response.task);
      else if (response?.message) { state.messages.push(response.message); renderMessages(); }
    } catch (error) {
      state.messages.push({ role: "assistant", text: `I couldn't start that request: ${error.message || "Please try again."}` }); renderMessages();
      if(!composer.value)composer.value=text;
    } finally { send.disabled = false;attach.disabled=false;composer.disabled=false; }
  });

  api.listConversations?.().then((result) => { state.conversations = result.items || result || []; renderConversations(); }).catch(() => {});
  return {
    openConversation,
    getState: () => ({ conversationId: state.conversationId, messages: state.messages, task: state.task }),
    destroy() { state.unsubscribe?.();for(const file of state.files){const url=state.previewUrls.get(file);if(url)URL.revokeObjectURL(url);}container.replaceChildren(); container.classList.remove("chat-workspace"); },
  };
}

export { escapeText, formatTime };
