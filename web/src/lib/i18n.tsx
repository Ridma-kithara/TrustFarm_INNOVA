/* Lightweight, dependency-free i18n store for TrustFarm INNOVA.
 *
 * - English is the source dictionary; every other locale falls back key-by-key to English.
 * - Sinhala ships with reviewed seed translations for global chrome and key workflows.
 * - Tamil is wired into the architecture (locale + fallback + script metadata) but has no
 *   machine-generated translations yet; add `ta` entries to enable it without refactoring.
 * - Language choice persists in localStorage (`tf.lang`), syncs across tabs and updates
 *   <html lang> so fonts/screen-readers follow the active locale.
 */
import {
  createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode,
} from "react";

export type Lang = "en" | "si" | "ta";

export type LocaleMeta = {
  code: Lang;
  label: string;
  englishLabel: string;
  short: string;
  ready: boolean;
};

export const LOCALES: LocaleMeta[] = [
  { code: "en", label: "English", englishLabel: "English", short: "EN", ready: true },
  { code: "si", label: "සිංහල", englishLabel: "Sinhala", short: "සිං", ready: true },
  { code: "ta", label: "தமிழ்", englishLabel: "Tamil", short: "த", ready: false },
];

const EN: Record<string, string> = {
  "app.tagline": "Trust-gated farm intelligence",
  "common.refresh": "Refresh",
  "common.cancel": "Cancel",
  "common.save": "Save",
  "common.close": "Close",
  "common.search": "Search",
  "common.loading": "Loading",
  "common.retry": "Try again",
  "common.back": "Back",
  "common.send": "Send",
  "common.delete": "Delete",
  "common.edit": "Edit",
  "common.reply": "Reply",
  "common.forward": "Forward",
  "common.copy": "Copy",
  "common.more": "More",
  "common.theme": "Appearance",
  "common.language": "Language",
  "common.you": "You",
  "common.online": "Online",
  "common.offline": "Offline",
  "theme.light": "Light",
  "theme.dark": "Dark",
  "theme.system": "System",
  "theme.switchLight": "Switch to light theme",
  "theme.switchDark": "Switch to dark theme",

  "nav.operations": "Operations",
  "nav.intelligence": "Intelligence",
  "nav.workspace": "Workspace",
  "nav.overview": "Overview",
  "nav.farms": "Farms & zones",
  "nav.field": "Field monitor",
  "nav.alerts": "Alerts",
  "nav.tasks": "Tasks & work",
  "nav.devices": "Devices",
  "nav.crops": "Crops & inventory",
  "nav.agro": "AGRO",
  "nav.chat": "Team chat",
  "nav.reports": "Reports & exports",
  "nav.people": "People & access",
  "nav.audit": "Audit trail",
  "nav.support": "Support",
  "nav.settings": "Settings",
  "nav.platform": "Platform",
  "nav.governance": "Governance",
  "nav.fleetOverview": "Fleet overview",
  "nav.customers": "Customers",
  "nav.fleetHealth": "Fleet health",
  "nav.deviceInventory": "Device inventory",
  "nav.deadLetters": "Dead letters",
  "nav.workOrders": "Work orders",
  "nav.supportInbox": "Support inbox",
  "nav.serviceGrants": "Service grants",
  "nav.assistantModels": "AGRO models",

  "shell.skip": "Skip to main content",
  "shell.sidebar": "Sidebar",
  "shell.primaryNav": "Primary navigation",
  "shell.openNav": "Open navigation",
  "shell.closeNav": "Close navigation",
  "shell.moreNav": "More navigation",
  "shell.account": "Account menu",
  "shell.workspaces": "Your workspaces",
  "shell.switchWorkspace": "Switch workspace",
  "shell.platformWorkspace": "Platform workspace",
  "shell.leaveCustomer": "Leave customer workspace",
  "shell.leaveCustomerHint": "Return to platform view",
  "shell.advisoryOnly": "Advisory only",
  "shell.advisoryHint": "No automatic equipment control",
  "shell.jumpTo": "Jump to…",
  "shell.openPalette": "Open command palette",
  "shell.notifications": "Notifications",
  "shell.offline": "You are offline. New data and actions are unavailable until the connection returns.",
  "shell.offlineShort": "Offline",
  "shell.grantBanner": "Support access via service grant.",
  "shell.returnPlatform": "Return to platform",
  "shell.profileSettings": "Profile & settings",
  "shell.signOut": "Sign out",
  "shell.signOutEverywhere": "Sign out everywhere",
  "shell.switchTheme": "Switch theme",
  "shell.languageMenu": "Change language",
  "shell.installHint": "Install TrustFarm INNOVA",

  "auth.welcomeBack": "Welcome back",
  "auth.signIn": "Sign in",
  "auth.email": "Work email",
  "auth.password": "Password",
  "auth.forgot": "Forgot password?",
  "auth.signingIn": "Signing in…",
  "auth.noAccount": "New to TrustFarm?",
  "auth.activateInvite": "Activate your invitation",
  "auth.resetPassword": "Reset your password",
  "auth.mfa": "Two-factor code",
  "auth.trustedBy": "Trust-gated intelligence for modern farms",

  "landing.eyebrow": "Trust-gated farm intelligence",
  "landing.title": "Know what your farm can trust — and what to do next.",
  "landing.subtitle": "TrustFarm INNOVA validates field telemetry, explains every trust score, and turns reliable signals into advisory-only guidance for every role on the farm.",
  "landing.cta": "Open your workspace",
  "landing.signIn": "Sign in",
  "landing.modulesTitle": "One calm workspace for the whole farm",
  "landing.securityTitle": "Built for multi-tenant trust",
  "landing.advisoryNote": "AI guidance is advisory only. TrustFarm never switches pumps, valves or machinery automatically.",

  "assistant.name": "AGRO",
  "assistant.tagline": "Adaptive Guidance & Rural Operations",
  "assistant.eyebrow": "Farm intelligence",
  "assistant.title": "AGRO",
  "assistant.subtitle": "Your advisory farm copilot. Grounded in validated telemetry, scoped to your farms and zones — never in control of equipment.",
  "assistant.newThread": "New conversation",
  "assistant.threads": "Conversations",
  "assistant.searchThreads": "Search conversations",
  "assistant.emptyTitle": "Ask AGRO about your farm",
  "assistant.emptyBody": "AGRO answers from your validated sensor readings, trust scores, alerts, weather and recommendations. It is advisory-only and always cites its scope.",
  "assistant.placeholder": "Ask AGRO about your farm…",
  "assistant.send": "Send",
  "assistant.stop": "Stop",
  "assistant.thinking": "AGRO is thinking…",
  "assistant.advisory": "Advisory only — no equipment is controlled.",
  "assistant.rename": "Rename conversation",
  "assistant.archive": "Archive conversation",
  "assistant.threadTitlePlaceholder": "Conversation title",
  "assistant.scope": "Scope",
  "assistant.deterministic": "Deterministic farm-context reply",
  "assistant.aiDegraded": "AI provider not configured — grounded fallback in use",
  "assistant.quota": "Daily quota",
  "assistant.usage": "Usage",

  "chat.eyebrow": "Communication",
  "chat.title": "Team chat",
  "chat.subtitle": "Secure, tenant-isolated conversations with your team. Messages stay inside your organisation and are retained for audit.",
  "chat.newChat": "New chat",
  "chat.newConversation": "New conversation",
  "chat.searchConversations": "Search conversations",
  "chat.searchMessages": "Search messages in this chat",
  "chat.archived": "Archived",
  "chat.allChats": "All chats",
  "chat.muted": "Muted",
  "chat.pin": "Pin chat",
  "chat.unpin": "Unpin chat",
  "chat.mute": "Mute notifications",
  "chat.unmute": "Unmute",
  "chat.archive": "Archive chat",
  "chat.unarchive": "Unarchive",
  "chat.participants": "Participants",
  "chat.addParticipant": "Add participant",
  "chat.removeParticipant": "Remove",
  "chat.typing": "typing…",
  "chat.onlineNow": "online now",
  "chat.typeMessage": "Type a message",
  "chat.typeMessageHint": "Type a message… Enter to send, Shift+Enter for a new line",
  "chat.readonly": "Your role has read-only access to this conversation.",
  "chat.readonlyBanner": "Read-only chat access",
  "chat.noConversations": "No conversations yet",
  "chat.noConversationsBody": "Start a direct message with a teammate or create a group for a farm team.",
  "chat.noMessages": "No messages yet",
  "chat.noMessagesBody": "Send the first message to start the conversation.",
  "chat.selectConversation": "Select a conversation",
  "chat.selectConversationBody": "Choose a conversation from the list to read messages and reply.",
  "chat.e2eNote": "Messages are visible only to conversation participants in this organisation and are logged in the audit trail.",
  "chat.scanNote": "Files are checked for type and size but have not been malware-scanned.",
  "chat.uploadImage": "Send image",
  "chat.uploadFile": "Send file",
  "chat.voiceNote": "Voice note",
  "chat.recordHint": "Click to record a voice note",
  "chat.recording": "Recording",
  "chat.stopRecording": "Stop and send",
  "chat.cancelRecording": "Cancel recording",
  "chat.replyTo": "Replying to",
  "chat.cancelReply": "Cancel reply",
  "chat.editing": "Editing message",
  "chat.saveEdit": "Save edit",
  "chat.edited": "edited",
  "chat.deleted": "This message was deleted",
  "chat.forwarded": "Forwarded",
  "chat.forwardTo": "Forward to…",
  "chat.forwardedTo": "Forwarded to {count} chat(s)",
  "chat.star": "Star",
  "chat.react": "React",
  "chat.unstar": "Unstar",
  "chat.starredMessages": "Starred messages",
  "chat.pinMessage": "Pin message",
  "chat.unpinMessage": "Unpin message",
  "chat.pinnedMessages": "Pinned messages",
  "chat.searchResults": "Search results",
  "chat.noResults": "No results found",
  "chat.callAudio": "Voice call",
  "chat.callVideo": "Video call",
  "chat.calling": "Calling…",
  "chat.incomingCall": "Incoming {kind} call",
  "chat.callConnecting": "Connecting…",
  "chat.callActive": "Call in progress",
  "chat.callEnded": "Call ended",
  "chat.callDeclined": "Call declined",
  "chat.callDecline": "Decline",
  "chat.callAccept": "Accept",
  "chat.callEnd": "End call",
  "chat.callMute": "Mute microphone",
  "chat.callUnmute": "Unmute microphone",
  "chat.callCameraOff": "Turn camera off",
  "chat.callCameraOn": "Turn camera on",
  "chat.callNoMedia": "Camera or microphone unavailable — joining in listen-only mode.",
  "chat.callNoTurn": "No TURN relay is configured. Calls work on the same network or with STUN traversal; some networks will fail.",
  "chat.callUnsupported": "This browser does not support WebRTC calls.",
  "chat.callNotEncrypted": "WebRTC transport security applies. No end-to-end encryption is claimed.",
  "chat.callReconnecting": "Media connection is recovering — attempting an ICE restart.",
  "chat.callOffline": "Network is offline. The call will try to reconnect when you are back online.",
  "chat.direct": "Direct message",
  "chat.group": "Group",
  "chat.farmChat": "Farm",
  "chat.started": "Started",
  "chat.team": "Team",
  "chat.noContacts": "No other active members are available to message.",
  "chat.participantFarm": "Participants must have access to this farm.",
  "chat.convName": "Conversation name",
  "chat.convNamePlaceholder": "e.g. North block harvest crew",
  "chat.startConversation": "Start conversation",
  "chat.deleteTitle": "Delete this message?",
  "chat.deleteBody": "The message text will be replaced with [deleted] for all participants. The deletion is written to the audit log and cannot be undone.",
  "chat.deleteConfirm": "Delete message",
  "chat.imagePreview": "Image preview",
  "chat.download": "Download",
  "chat.voiceUnsupported": "Voice recording is not supported in this browser.",
  "chat.recordingError": "Microphone access was denied or is unavailable.",
  "chat.realtimeOn": "Live",
  "chat.realtimeReconnecting": "Reconnecting…",

  "settings.appearance": "Appearance",
  "settings.appearanceHint": "Choose a theme for this device. The preference syncs across tabs and follows your system setting when set to System.",
  "settings.language": "Display language",
  "settings.languageHint": "Interface language for this device. Sinhala typography and line-height adjust automatically.",
  "settings.profile": "Your profile",
  "settings.profileHint": "Your name, phone number and display language. Your sign-in email is managed by your organisation.",
  "settings.fullName": "Full name",
  "settings.email": "Sign-in email",
  "settings.phone": "Phone number",
  "settings.saved": "Profile updated",
};

const SI: Record<string, string> = {
  "app.tagline": "විශ්වාසයෙන් සක්‍රීය ගොවි බුද්ධිය",
  "common.refresh": "යළි පූරණය",
  "common.cancel": "අවලංගු කරන්න",
  "common.save": "සුරකින්න",
  "common.close": "වසන්න",
  "common.search": "සොයන්න",
  "common.loading": "පූරණය වෙමින්",
  "common.retry": "නැවත උත්සාහ කරන්න",
  "common.back": "ආපසු",
  "common.send": "යවන්න",
  "common.delete": "මකන්න",
  "common.edit": "සංස්කරණය",
  "common.reply": "පිළිතුරු දෙන්න",
  "common.forward": "ඉදිරියට යවන්න",
  "common.copy": "පිටපත් කරන්න",
  "common.more": "තවත්",
  "common.theme": "පෙනුම",
  "common.language": "භාෂාව",
  "common.you": "ඔබ",
  "common.online": "සබැඳි",
  "common.offline": "නොබැඳි",
  "theme.light": "ආලෝකය",
  "theme.dark": "අඳුරු",
  "theme.system": "පද්ධතිය",
  "theme.switchLight": "ආලෝක තේමාවට මාරු වන්න",
  "theme.switchDark": "අඳුරු තේමාවට මාරු වන්න",

  "nav.operations": "මෙහෙයුම්",
  "nav.intelligence": "බුද්ධිය",
  "nav.workspace": "කාර්යාලය",
  "nav.overview": "සමස්ත දසුන",
  "nav.farms": "ගොවිබිම් සහ කලාප",
  "nav.field": "ක්ෂේත්‍ර නිරීක්ෂණය",
  "nav.alerts": "අනතුරු ඇඟවීම්",
  "nav.tasks": "කාර්යයන්",
  "nav.devices": "උපාංග",
  "nav.crops": "බෝග සහ ඉන්වෙන්ටරි",
  "nav.agro": "AGRO",
  "nav.chat": "කණ්ඩායම් කතාබහ",
  "nav.reports": "වාර්තා සහ අපනයන",
  "nav.people": "පුද්ගලයන් සහ ප්‍රවේශය",
  "nav.audit": "විගණන වාර්තාව",
  "nav.support": "සහාය",
  "nav.settings": "සැකසුම්",
  "nav.platform": "වේදිකාව",
  "nav.governance": "පාලනය",
  "nav.fleetOverview": "සමස්ත දසුන",
  "nav.customers": "පාරිභෝගිකයන්",
  "nav.fleetHealth": "උපාංග සෞඛ්‍යය",
  "nav.deviceInventory": "උපාංග ලැයිස්තුව",
  "nav.deadLetters": "අසාර්ථක පණිවිඩ",
  "nav.workOrders": "කාර්ය භාර",
  "nav.supportInbox": "සහාය එන පෙට්ටිය",
  "nav.serviceGrants": "සේවා අවසර",
  "nav.assistantModels": "AGRO ආකෘති",

  "shell.skip": "ප්‍රධාන අන්තර්ගතයට යන්න",
  "shell.sidebar": "පැති තීරුව",
  "shell.primaryNav": "ප්‍රධාන සංචාලනය",
  "shell.openNav": "සංචාලනය විවෘත කරන්න",
  "shell.closeNav": "සංචාලනය වසන්න",
  "shell.moreNav": "තවත් සංචාලනය",
  "shell.account": "ගිණුම් මෙනුව",
  "shell.workspaces": "ඔබේ කාර්යාල",
  "shell.switchWorkspace": "කාර්යාලය මාරු කරන්න",
  "shell.platformWorkspace": "වේදිකා කාර්යාලය",
  "shell.leaveCustomer": "පාරිභෝගික කාර්යාලයෙන් ඉවත් වන්න",
  "shell.leaveCustomerHint": "වේදිකා දසුනට ආපසු යන්න",
  "shell.advisoryOnly": "උපදෙස් පමණි",
  "shell.advisoryHint": "උපාංග ස්වයංක්‍රීයව පාලනය නොවේ",
  "shell.jumpTo": "ඉක්මන් සංචාලනය…",
  "shell.openPalette": "විධාන පුවරුව විවෘත කරන්න",
  "shell.notifications": "දැනුම්දීම්",
  "shell.offline": "ඔබ නොබැඳිව සිටී. සම්බන්ධතාවය ආපසු පැමිණෙන තෙක් නව දත්ත සහ ක්‍රියා ලබා ගත නොහැක.",
  "shell.offlineShort": "නොබැඳි",
  "shell.grantBanner": "සේවා අවසරයක් මගින් සහාය ප්‍රවේශය.",
  "shell.returnPlatform": "වේදිකාවට ආපසු",
  "shell.profileSettings": "පැතිකඩ සහ සැකසුම්",
  "shell.signOut": "ඉවත් වන්න",
  "shell.signOutEverywhere": "සියලු තැන්වලින් ඉවත් වන්න",
  "shell.switchTheme": "තේමාව මාරු කරන්න",
  "shell.languageMenu": "භාෂාව වෙනස් කරන්න",

  "auth.welcomeBack": "ආයුබෝවන් නැවතත්",
  "auth.signIn": "පුරන්න",
  "auth.email": "වැඩ ඊමේල්",
  "auth.password": "මුරපදය",
  "auth.forgot": "මුරපදය අමතක වුණාද?",
  "auth.signingIn": "පිවිසෙමින්…",
  "auth.noAccount": "TrustFarm ට අලුත්ද?",
  "auth.activateInvite": "ඔබේ ආරාධනය සක්‍රීය කරන්න",
  "auth.resetPassword": "මුරපදය නැවත සකසන්න",
  "auth.mfa": "ද්වි-සාධක කේතය",
  "auth.trustedBy": "නවීන ගොවිබිම් සඳහා විශ්වාසනීය බුද්ධිය",

  "landing.eyebrow": "විශ්වාසයෙන් සක්‍රීය ගොවි බුද්ධිය",
  "landing.title": "ඔබේ ගොවිබිමේ විශ්වාස කළ හැක්කේ කුමක්ද — ඊළඟ පියවර කුමක්ද යන්න දැනගන්න.",
  "landing.subtitle": "TrustFarm INNOVA ක්ෂේත්‍ර දත්ත සත්‍යාපනය කරයි, සෑම විශ්වාස ලකුණු කිරීමක්ම පැහැදිලි කරයි, සහ විශ්වාසදායක සංඥා උපදේශක මාර්ගෝපදේශ බවට පත් කරයි.",
  "landing.cta": "ඔබේ කාර්යාලය විවෘත කරන්න",
  "landing.signIn": "පුරන්න",
  "landing.modulesTitle": "මුළු ගොවිබිමටම එකම සන්සුන් කාර්යාලය",
  "landing.securityTitle": "බහු-බදුකරු විශ්වාසය සඳහා නිර්මිත",
  "landing.advisoryNote": "AI මාර්ගෝපදේශ උපදේශක පමණි. TrustFarm කිසිවිටෙකත් පොම්ප, කපාට හෝ යන්ත්‍ර ස්වයංක්‍රීයව ක්‍රියාත්මක නොකරයි.",

  "assistant.name": "AGRO",
  "assistant.tagline": "අනුවර්තී මාර්ගෝපදේශ සහ ග්‍රාමීය මෙහෙයුම්",
  "assistant.eyebrow": "ගොවි බුද්ධිය",
  "assistant.title": "AGRO",
  "assistant.subtitle": "ඔබේ උපදේශක ගොවි සහායකයා. සත්‍යාපිත දත්ත මත පදනම්ව, ඔබේ ගොවිබිම් සහ කලාප වලට සීමා කර ඇත — උපාංග පාලනයක් සිදු නොකරයි.",
  "assistant.newThread": "නව සංවාදය",
  "assistant.threads": "සංවාද",
  "assistant.searchThreads": "සංවාද සොයන්න",
  "assistant.emptyTitle": "ඔබේ ගොවිබිම ගැන AGRO ගෙන් අසන්න",
  "assistant.emptyBody": "AGRO ඔබේ සත්‍යාපිත සංවේදක කියවීම්, විශ්වාස ලකුණු, අනතුරු ඇඟවීම්, කාලගුණය සහ නිර්දේශ මත පිළිතුරු දෙයි. එය උපදේශක පමණක් වන අතර එහි විෂය පථය සඳහන් කරයි.",
  "assistant.placeholder": "ඔබේ ගොවිබිම ගැන AGRO ගෙන් අසන්න…",
  "assistant.send": "යවන්න",
  "assistant.stop": "නවත්වන්න",
  "assistant.thinking": "AGRO සිතමින්…",
  "assistant.advisory": "උපදෙස් පමණි — කිසිදු උපාංගයක් පාලනය නොවේ.",
  "assistant.rename": "සංවාදය නම වෙනස් කරන්න",
  "assistant.archive": "සංවාදය සංරක්ෂණය කරන්න",
  "assistant.threadTitlePlaceholder": "සංවාදයේ නම",
  "assistant.scope": "විෂය පථය",
  "assistant.deterministic": "ගොවි සන්දර්භය මත තීරණාත්මක පිළිතුර",
  "assistant.aiDegraded": "AI සේවාදායකය සකසා නැත — ස්ථාවර ප්‍රතිචාරය භාවිත වේ",
  "assistant.quota": "දෛනික සීමාව",
  "assistant.usage": "භාවිතය",

  "chat.eyebrow": "සන්නිවේදනය",
  "chat.title": "කණ්ඩායම් කතාබහ",
  "chat.subtitle": "ඔබේ කණ්ඩායම සමඟ ආරක්ෂිත, ආයතනයෙන් වෙන් කළ සංවාද. පණිවිඩ ඔබේ සංවිධානය තුළම රඳා පවතින අතර විගණනය සඳහා තබා ගනී.",
  "chat.newChat": "නව කතාබහ",
  "chat.newConversation": "නව සංවාදය",
  "chat.searchConversations": "සංවාද සොයන්න",
  "chat.searchMessages": "මෙම කතාබහේ පණිවිඩ සොයන්න",
  "chat.archived": "සංරක්ෂිත",
  "chat.allChats": "සියලු කතාබහ",
  "chat.muted": "නිහඬ කළ",
  "chat.pin": "කතාබහ අමුණන්න",
  "chat.unpin": "අමුණන ලද ඉවත් කරන්න",
  "chat.mute": "දැනුම්දීම් නිහඬ කරන්න",
  "chat.unmute": "නිහඬ ඉවත් කරන්න",
  "chat.archive": "කතාබහ සංරක්ෂණය කරන්න",
  "chat.unarchive": "සංරක්ෂණයෙන් ඉවත් කරන්න",
  "chat.participants": "සහභාගිවන්නන්",
  "chat.addParticipant": "සහභාගිවන්නෙකු එක් කරන්න",
  "chat.removeParticipant": "ඉවත් කරන්න",
  "chat.typing": "ලියමින්…",
  "chat.onlineNow": "දැන් සබැඳිව",
  "chat.typeMessage": "පණිවිඩයක් ලියන්න",
  "chat.typeMessageHint": "පණිවිඩයක් ලියන්න… යැවීමට Enter, නව පේළියකට Shift+Enter",
  "chat.readonly": "ඔබේ භූමිකාවට මෙම සංවාදය කියවීමට පමණක් අවසර ඇත.",
  "chat.readonlyBanner": "කියවීමට පමණක් කතාබහ",
  "chat.noConversations": "තවම සංවාද නැත",
  "chat.noConversationsBody": "සගයෙකු සමඟ සෘජු පණිවිඩයක් ආරම්භ කරන්න හෝ ගොවි කණ්ඩායමක් සඳහා සමූහයක් සාදන්න.",
  "chat.noMessages": "තවම පණිවිඩ නැත",
  "chat.noMessagesBody": "සංවාදය ආරම්භ කිරීමට පළමු පණිවිඩය යවන්න.",
  "chat.selectConversation": "සංවාදයක් තෝරන්න",
  "chat.selectConversationBody": "පණිවිඩ කියවීමට සහ පිළිතුරු දීමට ලැයිස්තුවෙන් සංවාදයක් තෝරන්න.",
  "chat.e2eNote": "පණිවිඩ මෙම සංවිධානයේ සංවාද සහභාගිවන්නන්ට පමණක් දිස්වන අතර විගණන වාර්තාවේ සටහන් වේ.",
  "chat.scanNote": "ගොනු වර්ගය සහ ප්‍රමාණය පරීක්ෂා කෙරේ; නමුත් මැල්වෙයාර් ස්කෑන් නොකෙරේ.",
  "chat.uploadImage": "රූපය යවන්න",
  "chat.uploadFile": "ගොනුව යවන්න",
  "chat.voiceNote": "හඬ සටහන",
  "chat.recordHint": "හඬ සටහනක් පටිගත කිරීමට ක්ලික් කරන්න",
  "chat.recording": "පටිගත වෙමින්",
  "chat.stopRecording": "නවත්වා යවන්න",
  "chat.cancelRecording": "පටිගත කිරීම අවලංගු කරන්න",
  "chat.replyTo": "පිළිතුරු දෙමින්",
  "chat.cancelReply": "පිළිතුර අවලංගු කරන්න",
  "chat.editing": "පණිවිඩය සංස්කරණය වෙමින්",
  "chat.saveEdit": "වෙනස්කම් සුරකින්න",
  "chat.edited": "සංස්කරණය කළ",
  "chat.deleted": "මෙම පණිවිඩය මකා ඇත",
  "chat.forwarded": "ඉදිරියට යවන ලදි",
  "chat.forwardTo": "ඉදිරියට යවන්න…",
  "chat.forwardedTo": "කතාබහ {count} කට ඉදිරියට යවන ලදි",
  "chat.star": "තරු ලකුණු",
  "chat.react": "ප්‍රතිචාර දක්වන්න",
  "chat.unstar": "තරු ඉවත් කරන්න",
  "chat.starredMessages": "තරු ලකුණු කළ පණිවිඩ",
  "chat.pinMessage": "පණිවිඩය අමුණන්න",
  "chat.unpinMessage": "පණිවිඩය ඉවත් කරන්න",
  "chat.pinnedMessages": "අමුණන ලද පණිවිඩ",
  "chat.searchResults": "සෙවුම් ප්‍රතිඵල",
  "chat.noResults": "ප්‍රතිඵල හමු නොවීය",
  "chat.callAudio": "හඬ ඇමතුම",
  "chat.callVideo": "වීඩියෝ ඇමතුම",
  "chat.calling": "ඇමතුම් ගනිමින්…",
  "chat.incomingCall": "එන {kind} ඇමතුම",
  "chat.callConnecting": "සම්බන්ධ වෙමින්…",
  "chat.callActive": "ඇමතුම ක්‍රියාත්මකයි",
  "chat.callEnded": "ඇමතුම අවසන්",
  "chat.callDeclined": "ඇමතුම ප්‍රතික්ෂේප විය",
  "chat.callDecline": "ප්‍රතික්ෂේප කරන්න",
  "chat.callAccept": "පිළිගන්න",
  "chat.callEnd": "ඇමතුම අවසන් කරන්න",
  "chat.callMute": "මයික්‍රොෆෝනය නිහඬ කරන්න",
  "chat.callUnmute": "මයික්‍රොෆෝනය සක්‍රීය කරන්න",
  "chat.callCameraOff": "කැමරාව වසන්න",
  "chat.callCameraOn": "කැමරාව සක්‍රීය කරන්න",
  "chat.callNoMedia": "කැමරාව හෝ මයික්‍රොෆෝනය නොමැත — ශ්‍රවණ ප්‍රකාරයෙන් එක් වෙමින්.",
  "chat.callNoTurn": "TURN රිලේ සකසා නැත. එකම ජාලයේ හෝ STUN හරහා ඇමතුම් ක්‍රියා කරයි; සමහර ජාලවල අසාර්ථක විය හැක.",
  "chat.callUnsupported": "මෙම බ්‍රව්සරය WebRTC ඇමතුම් සඳහා සහාය නොදක්වයි.",
  "chat.callNotEncrypted": "WebRTC ප්‍රවාහන ආරක්ෂාව අදාළ වේ. අන්තයේ සිට අන්තය දක්වා සංකේතනයක් බවට හිමිකම් නොකෙරේ.",
  "chat.callReconnecting": "මාධ්‍ය සම්බන්ධතාව නැවත සකසමින් — ICE නැවත ආරම්භ කරමින්.",
  "chat.callOffline": "ජාලය නොබැඳිය. නැවත සම්බන්ධ වූ විට ඇමතුම නැවත සම්බන්ධ වීමට උත්සාහ කරයි.",
  "chat.direct": "සෘජු පණිවිඩය",
  "chat.group": "සමූහය",
  "chat.farmChat": "ගොවිබිම",
  "chat.started": "ආරම්භ කළේ",
  "chat.team": "කණ්ඩායම",
  "chat.noContacts": "පණිවිඩ යැවීමට වෙනත් සක්‍රීය සාමාජිකයන් නොමැත.",
  "chat.participantFarm": "සහභාගිවන්නන්ට මෙම ගොවිබිමට ප්‍රවේශය තිබිය යුතුය.",
  "chat.convName": "සංවාදයේ නම",
  "chat.convNamePlaceholder": "උදා: උතුරු කොටස අස්වනු කණ්ඩායම",
  "chat.startConversation": "සංවාදය ආරම්භ කරන්න",
  "chat.deleteTitle": "මෙම පණිවිඩය මකන්නද?",
  "chat.deleteBody": "සියලු සහභාගිවන්නන් සඳහා පණිවිඩ පෙළ [deleted] ලෙස වෙනස් වේ. මෙය විගණන වාර්තාවේ සටහන් වන අතර ආපසු හැරවිය නොහැක.",
  "chat.deleteConfirm": "පණිවිඩය මකන්න",
  "chat.imagePreview": "රූප පෙරදසුන",
  "chat.download": "බාගන්න",
  "chat.voiceUnsupported": "මෙම බ්‍රව්සරයේ හඬ පටිගත කිරීම සඳහා සහාය නොදක්වයි.",
  "chat.recordingError": "මයික්‍රොෆෝන අවසරය ප්‍රතික්ෂේප විය හෝ නොමැත.",
  "chat.realtimeOn": "සජීවී",
  "chat.realtimeReconnecting": "නැවත සම්බන්ධ වෙමින්…",

  "settings.appearance": "පෙනුම",
  "settings.appearanceHint": "මෙම උපාංගය සඳහා තේමාවක් තෝරන්න. මනාපය ටැබ් අතර සමමුහුර්ත වන අතර පද්ධතිය තෝරාගත් විට ඔබේ පද්ධති සැකසුම අනුගමනය කරයි.",
  "settings.language": "දර්ශන භාෂාව",
  "settings.languageHint": "මෙම උපාංගය සඳහා අතුරුමුහුණත් භාෂාව. සිංහල අකුරු සහ පේළි උස ස්වයංක්‍රීයව සකස් වේ.",
  "settings.profile": "ඔබේ පැතිකඩ",
  "settings.profileHint": "ඔබේ නම, දුරකථන අංකය සහ දර්ශන භාෂාව. පිවිසුම් ඊමේල් ඔබේ සංවිධානය විසින් කළමනාකරණය කරයි.",
  "settings.fullName": "සම්පූර්ණ නම",
  "settings.email": "පිවිසුම් ඊමේල්",
  "settings.phone": "දුරකථන අංකය",
  "settings.saved": "පැතිකඩ යාවත්කාලීන විය",
};

const TA: Record<string, string> = {};

export const DICTIONARIES: Record<Lang, Record<string, string>> = { en: EN, si: SI, ta: TA };

const LANG_KEY = "tf.lang";

function readStoredLang(): Lang {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === "en" || saved === "si" || saved === "ta") return saved;
  } catch { /* ignore */ }
  return "en";
}

function resolveKey(lang: Lang, key: string): string | undefined {
  return DICTIONARIES[lang]?.[key] ?? (lang !== "en" ? DICTIONARIES.en[key] : undefined);
}

function applyLangToDocument(lang: Lang) {
  document.documentElement.lang = lang;
  document.documentElement.dataset.lang = lang;
}

type I18nValue = {
  lang: Lang;
  locale: LocaleMeta;
  locales: LocaleMeta[];
  setLang: (lang: Lang) => void;
  t: (key: string, vars?: Record<string, string | number>) => string;
};

const I18nContext = createContext<I18nValue | null>(null);
let memoryLang: Lang | null = null;

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => {
    if (memoryLang === null) memoryLang = readStoredLang();
    return memoryLang;
  });

  useEffect(() => {
    memoryLang = lang;
    applyLangToDocument(lang);
    try { localStorage.setItem(LANG_KEY, lang); } catch { /* ignore */ }
    const onStorage = (e: StorageEvent) => {
      if (e.key !== LANG_KEY) return;
      const next = readStoredLang();
      memoryLang = next;
      setLangState(next);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [lang]);

  const setLang = useCallback((next: Lang) => {
    const meta = LOCALES.find((l) => l.code === next);
    if (!meta || !meta.ready) return;
    memoryLang = next;
    setLangState(next);
    applyLangToDocument(next);
    try { localStorage.setItem(LANG_KEY, next); } catch { /* ignore */ }
  }, []);

  const value = useMemo<I18nValue>(() => {
    const locale = LOCALES.find((l) => l.code === lang) ?? LOCALES[0];
    const t = (key: string, vars?: Record<string, string | number>) => {
      let out = resolveKey(lang, key) ?? key;
      if (vars) {
        for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(String(v));
      }
      return out;
    };
    return { lang, locale, locales: LOCALES, setLang, t };
  }, [lang, setLang]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    // Safe fallback when a component renders outside the provider (tests/storybook).
    const locale = LOCALES[0];
    return {
      lang: "en", locale, locales: LOCALES, setLang: () => undefined,
      t: (key, vars) => {
        let out = resolveKey("en", key) ?? key;
        if (vars) for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(String(v));
        return out;
      },
    };
  }
  return ctx;
}

/** Small standalone language menu used in the shell, landing and auth screens. */
export function languageLabel(code: Lang): string {
  return LOCALES.find((l) => l.code === code)?.label ?? "English";
}
