import 'dart:async';

import 'package:flutter/material.dart';

import '../core/app_scope.dart';
import '../core/app_state.dart';
import '../core/design.dart';
import '../core/formatters.dart';
import '../core/models.dart';
import '../widgets/glass.dart';
import '../widgets/layout.dart';
import '../widgets/states.dart';

/// Team communication: tenant-isolated direct and group conversations backed
/// by the same REST API and PostgreSQL RLS policies as the web workspace.
class ChatScreen extends StatefulWidget {
  const ChatScreen({super.key});

  @override
  State<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends State<ChatScreen> {
  final _composer = TextEditingController();
  final _scroll = ScrollController();
  bool _started = false;
  bool _autoSelected = false;
  int? _loadingThread;
  String? _threadError;
  bool _sending = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    final controller = AppScope.read(context);
    if (!controller.chatLoaded) controller.refreshChat();
    final id = controller.selectedConversationId;
    if (id != null) {
      _open(id);
    }
  }

  @override
  void dispose() {
    _composer.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _open(int id, {bool load = true}) async {
    final controller = AppScope.read(context);
    controller.selectConversation(id);
    setState(() {
      _threadError = null;
      if (load) _loadingThread = id;
    });
    if (!load) return;
    try {
      final rows = await controller.loadChatMessages(id);
      final last = rows.isEmpty ? null : rows.last.id;
      unawaited(controller.api.markConversationRead(id, lastMessageId: last));
      if (mounted) {
        setState(() => _loadingThread = null);
        _scrollToEnd();
      }
    } catch (error) {
      if (mounted) {
        setState(() {
          _loadingThread = null;
          _threadError = error.toString();
        });
      }
    }
  }

  void _scrollToEnd() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scroll.hasClients) return;
      _scroll.animateTo(
        _scroll.position.maxScrollExtent,
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOut,
      );
    });
  }

  Future<void> _send(int conversationId) async {
    final text = _composer.text.trim();
    if (text.isEmpty || _sending) return;
    final controller = AppScope.read(context);
    setState(() => _sending = true);
    final sent = await controller.sendChatMessage(conversationId, text);
    if (!mounted) return;
    setState(() {
      _sending = false;
      if (sent != null) _composer.clear();
    });
    if (sent != null) {
      try {
        final rows = await controller.loadChatMessages(conversationId);
        final last = rows.isEmpty ? null : rows.last.id;
        unawaited(
            controller.api.markConversationRead(conversationId, lastMessageId: last));
      } catch (_) {
        // The optimistic list already holds the sent message.
      }
      _scrollToEnd();
    }
  }

  @override
  Widget build(BuildContext context) {
    final controller = AppScope.of(context);
    final width = MediaQuery.sizeOf(context).width;
    final wide = width >= 860;
    final selectedId = controller.selectedConversationId;
    final selected = controller.conversations
        .where((c) => c.id == selectedId)
        .firstOrNull;

    // On wide layouts open the first conversation automatically; on phones
    // the user always starts on the conversation list.
    if (wide && !_autoSelected && controller.chatLoaded && selected == null) {
      final first = controller.conversations.firstOrNull;
      if (first != null) {
        _autoSelected = true;
        WidgetsBinding.instance.addPostFrameCallback((_) => _open(first.id));
      }
    }

    final list = _ConversationList(
      controller: controller,
      selectedId: wide ? selectedId : null,
      onOpen: (id) => _open(id),
      onRefresh: controller.refreshChat,
    );

    final thread = selected == null
        ? EmptyState(
            icon: Icons.forum_outlined,
            title: controller.t('Pick a conversation', 'සංවාදයක් තෝරන්න'),
            message: controller.t(
              'Choose a direct or group chat to read and send messages.',
              'පණිවිඩ කියවීමට සහ යැවීමට සෘජු හෝ කණ්ඩායම් කතාබහක් තෝරන්න.',
            ),
          )
        : _ThreadPane(
            controller: controller,
            conversation: selected,
            messages: controller.chatMessages[selected.id] ?? const [],
            loading: _loadingThread == selected.id,
            error: _threadError,
            composer: _composer,
            sending: _sending,
            scroll: _scroll,
            onBack: wide
                ? null
                : () {
                    controller.selectConversation(null);
                    setState(() {});
                  },
            onRetry: () => _open(selected.id),
            onSend: () => _send(selected.id),
          );

    if (wide) {
      return PagePadding(
        maxWidth: 1320,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            PageHeader(
              title: controller.t('Team chat', 'කණ්ඩායම් කතාබහ'),
              subtitle: controller.t(
                'Private direct & group messaging · tenant isolated',
                'පුද්ගලික සහ කණ්ඩායම් පණිවිඩ · ආයතනයෙන් වෙන් කළ',
              ),
              showZone: false,
              showTrust: false,
              actions: [
                TfIconButton(
                  icon: Icons.refresh_rounded,
                  tooltip: controller.t('Refresh conversations', 'සංවාද නැවුම් කරන්න'),
                  active: controller.chatLoading,
                  onPressed: controller.chatLoading ? null : controller.refreshChat,
                ),
              ],
            ),
            const SizedBox(height: 14),
            if (controller.chatOffline)
              Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: OfflineBanner(
                  cachedAt: controller.chatUpdatedAt,
                  onRetry: controller.refreshChat,
                ),
              ),
            Expanded(
              child: Row(
                children: [
                  SizedBox(width: 330, child: list),
                  const SizedBox(width: 14),
                  Expanded(child: thread),
                ],
              ),
            ),
          ],
        ),
      );
    }

    return PagePadding(
      maxWidth: 900,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          PageHeader(
            title: selected == null
                ? controller.t('Team chat', 'කණ්ඩායම් කතාබහ')
                : selected.title,
            subtitle: selected == null
                ? controller.t('Private & group conversations', 'පුද්ගලික සහ කණ්ඩායම් සංවාද')
                : selected.isGroup
                    ? controller.t(
                        '${selected.participants.length} participants · group',
                        'සාමාජිකයන් ${selected.participants.length} · කණ්ඩායම',
                      )
                    : controller.t('Direct message', 'සෘජු පණිවිඩය'),
            showZone: false,
            showTrust: false,
            leading: selected != null
                ? TfIconButton(
                    icon: Icons.arrow_back_rounded,
                    tooltip: controller.t('Back to conversations', 'සංවාද වෙත ආපසු'),
                    onPressed: () {
                      controller.selectConversation(null);
                      setState(() {});
                    },
                  )
                : null,
            actions: [
              TfIconButton(
                icon: Icons.refresh_rounded,
                tooltip: controller.t('Refresh conversations', 'සංවාද නැවුම් කරන්න'),
                active: controller.chatLoading,
                onPressed: controller.chatLoading ? null : controller.refreshChat,
              ),
            ],
          ),
          const SizedBox(height: 12),
          if (selected == null && controller.chatOffline)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: OfflineBanner(
                cachedAt: controller.chatUpdatedAt,
                onRetry: controller.refreshChat,
              ),
            ),
          Expanded(child: selected == null ? list : thread),
        ],
      ),
    );
  }
}

class _ConversationList extends StatelessWidget {
  const _ConversationList({
    required this.controller,
    required this.selectedId,
    required this.onOpen,
    required this.onRefresh,
  });

  final AppController controller;
  final int? selectedId;
  final ValueChanged<int> onOpen;
  final Future<void> Function() onRefresh;

  @override
  Widget build(BuildContext context) {
    if (controller.chatLoading && !controller.chatLoaded) {
      return Center(child: CircularProgressIndicator(color: TfColors.mint));
    }
    if (controller.chatError != null && controller.conversations.isEmpty) {
      return ErrorState(message: controller.chatError!, onRetry: onRefresh);
    }
    return RefreshIndicator(
      onRefresh: onRefresh,
      color: TfColors.mint,
      backgroundColor: TfColors.surfaceHigh,
      child: controller.conversations.isEmpty
          ? ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: EdgeInsets.only(bottom: pageBottomInset(context)),
              children: [
                const SizedBox(height: 40),
                EmptyState(
                  icon: Icons.chat_bubble_outline_rounded,
                  title: controller.t('No conversations yet', 'තවම සංවාද නැත'),
                  message: controller.t(
                    'When your farm team starts a direct or group chat, it will appear here. Conversations are created from the web workspace.',
                    'ඔබේ ගොවි කණ්ඩායම සෘජු හෝ කණ්ඩායම් කතාබහක් ආරම්භ කළ විට එය මෙහි දිස්වේ. සංවාද වෙබ් වැඩබිමෙන් සාදනු ලැබේ.',
                  ),
                  action: TfButton(
                    label: controller.t('Refresh', 'නැවුම් කරන්න'),
                    icon: Icons.refresh_rounded,
                    secondary: true,
                    onPressed: onRefresh,
                  ),
                ),
              ],
            )
          : ListView.separated(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: EdgeInsets.only(bottom: pageBottomInset(context)),
              itemCount: controller.conversations.length,
              separatorBuilder: (_, __) => const SizedBox(height: 8),
              itemBuilder: (context, index) {
                final c = controller.conversations[index];
                return _ConversationTile(
                  conversation: c,
                  selected: c.id == selectedId,
                  onTap: () => onOpen(c.id),
                );
              },
            ),
    );
  }
}

class _ConversationTile extends StatelessWidget {
  const _ConversationTile({
    required this.conversation,
    required this.selected,
    required this.onTap,
  });

  final ChatConversation conversation;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final unread = conversation.unreadCount > 0;
    final initials = conversation.title
        .trim()
        .split(RegExp(r'\s+'))
        .where((p) => p.isNotEmpty)
        .take(2)
        .map((p) => p[0].toUpperCase())
        .join();
    return GlassPanel(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
      radius: TfRadius.md,
      color: selected
          ? TfColors.mint.withValues(alpha: 0.12)
          : TfColors.surfaceGlass.withValues(alpha: 0.55),
      borderColor: selected
          ? TfColors.mint.withValues(alpha: 0.35)
          : TfColors.line,
      onTap: onTap,
      semanticLabel: 'Open conversation ${conversation.title}',
      child: Row(
        children: [
          Container(
            width: 38,
            height: 38,
            decoration: BoxDecoration(
              color: TfColors.mint.withValues(alpha: 0.12),
              shape: BoxShape.circle,
              border: Border.all(color: TfColors.mint.withValues(alpha: 0.25)),
            ),
            alignment: Alignment.center,
            child: conversation.isGroup
                ? Icon(Icons.groups_rounded, size: 18, color: TfColors.mint)
                : Text(
                    initials.isEmpty ? '?' : initials,
                    style: TfType.title(12, color: TfColors.mint),
                  ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        conversation.title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TfType.title(13.5,
                            color: TfColors.text),
                      ),
                    ),
                    if (conversation.pinned)
                      Icon(Icons.push_pin_rounded,
                          size: 12, color: TfColors.gold),
                    if (conversation.lastMessageAt != null) ...[
                      const SizedBox(width: 6),
                      Text(
                        timeAgo(conversation.lastMessageAt),
                        style: TfType.body(9, color: TfColors.textMuted),
                      ),
                    ],
                  ],
                ),
                const SizedBox(height: 3),
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        conversation.lastMessage?.isNotEmpty == true
                            ? conversation.lastMessage!
                            : (conversation.description.isNotEmpty
                                ? conversation.description
                                : 'No messages yet'),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TfType.body(10.5,
                            color: unread ? TfColors.text : TfColors.textMuted),
                      ),
                    ),
                    if (unread) ...[
                      const SizedBox(width: 6),
                      Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 6, vertical: 2),
                        decoration: BoxDecoration(
                          color: TfColors.mint,
                          borderRadius: BorderRadius.circular(TfRadius.pill),
                        ),
                        child: Text(
                          '${conversation.unreadCount}',
                          style: TfType.body(8.5,
                              color: TfColors.isLight
                                  ? Colors.white
                                  : TfColors.ink,
                              weight: FontWeight.w700),
                        ),
                      ),
                    ],
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _ThreadPane extends StatelessWidget {
  const _ThreadPane({
    required this.controller,
    required this.conversation,
    required this.messages,
    required this.loading,
    required this.error,
    required this.composer,
    required this.sending,
    required this.scroll,
    required this.onBack,
    required this.onRetry,
    required this.onSend,
  });

  final AppController controller;
  final ChatConversation conversation;
  final List<ChatMessage> messages;
  final bool loading;
  final String? error;
  final TextEditingController composer;
  final bool sending;
  final ScrollController scroll;
  final VoidCallback? onBack;
  final VoidCallback onRetry;
  final VoidCallback onSend;

  @override
  Widget build(BuildContext context) {
    final myId = controller.user?.id;
    final narrow = MediaQuery.sizeOf(context).width < 860;
    return GlassPanel(
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
      radius: TfRadius.lg,
      child: Column(
        children: [
          Row(
            children: [
              if (onBack != null) ...[
                IconButton(
                  tooltip: controller.t('Back', 'ආපසු'),
                  onPressed: onBack,
                  icon: Icon(Icons.arrow_back_rounded,
                      size: 18, color: TfColors.textDim),
                  visualDensity: VisualDensity.compact,
                ),
              ],
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      conversation.title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TfType.title(14),
                    ),
                    Text(
                      conversation.isGroup
                          ? conversation.participants
                              .map((p) => p.name)
                              .take(4)
                              .join(', ')
                          : controller.t('Direct message · encrypted in transit',
                              'සෘජු පණිවිඩය · ගමන් කිරීමේදී ආරක්ෂිත'),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TfType.body(9.5, color: TfColors.textMuted),
                    ),
                  ],
                ),
              ),
              IconButton(
                tooltip: controller.t('Reload messages', 'පණිවිඩ නැවුම් කරන්න'),
                onPressed: onRetry,
                icon: Icon(Icons.refresh_rounded,
                    size: 17, color: TfColors.textMuted),
                visualDensity: VisualDensity.compact,
              ),
            ],
          ),
          Container(height: 1, margin: const EdgeInsets.only(bottom: 6), color: TfColors.line),
          if (controller.chatError != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: InlineNotice(
                message: controller.chatError!,
                color: TfColors.amber,
                icon: Icons.error_outline_rounded,
              ),
            ),
          Expanded(
            child: loading && messages.isEmpty
                ? Center(
                    child: CircularProgressIndicator(color: TfColors.mint))
                : error != null && messages.isEmpty
                    ? ErrorState(message: error!, onRetry: onRetry)
                    : messages.isEmpty
                        ? EmptyState(
                            icon: Icons.waving_hand_outlined,
                            title: controller.t('Start the conversation',
                                'කතාබහ ආරම්භ කරන්න'),
                            message: controller.t(
                              'Send the first message to your team.',
                              'ඔබේ කණ්ඩායමට පළමු පණිවිඩය යවන්න.',
                            ),
                          )
                        : ListView.builder(
                            controller: scroll,
                            padding: const EdgeInsets.symmetric(vertical: 6),
                            itemCount: messages.length,
                            itemBuilder: (context, index) {
                              final m = messages[index];
                              return _MessageBubble(
                                message: m,
                                mine: m.senderUserId == myId,
                                showSender: conversation.isGroup,
                              );
                            },
                          ),
          ),
          SafeArea(
            top: false,
            minimum: EdgeInsets.only(
                bottom: narrow && onBack != null
                    ? pageBottomInset(context, nav: 92, plain: 10)
                    : 0),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Expanded(
                  child: TextField(
                    controller: composer,
                    enabled: !sending,
                    minLines: 1,
                    maxLines: 4,
                    textInputAction: TextInputAction.send,
                    onSubmitted: (_) => onSend(),
                    style: TfType.body(13, color: TfColors.text),
                    decoration: InputDecoration(
                      hintText: controller.t(
                          'Message ${conversation.title}', '${conversation.title} වෙත පණිවිඩයක්'),
                      isDense: true,
                      contentPadding: const EdgeInsets.symmetric(
                          horizontal: 14, vertical: 11),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                Semantics(
                  button: true,
                  label: controller.t('Send message', 'පණිවිඩය යවන්න'),
                  child: IconButton(
                    onPressed: sending ? null : onSend,
                    style: IconButton.styleFrom(
                      backgroundColor: TfColors.mint,
                      foregroundColor:
                          TfColors.isLight ? Colors.white : TfColors.ink,
                      minimumSize: const Size(42, 42),
                    ),
                    icon: sending
                        ? SizedBox(
                            width: 15,
                            height: 15,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: TfColors.isLight
                                  ? Colors.white
                                  : TfColors.ink,
                            ),
                          )
                        : const Icon(Icons.send_rounded, size: 18),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _MessageBubble extends StatelessWidget {
  const _MessageBubble({
    required this.message,
    required this.mine,
    required this.showSender,
  });

  final ChatMessage message;
  final bool mine;
  final bool showSender;

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.only(
      topLeft: const Radius.circular(14),
      topRight: const Radius.circular(14),
      bottomLeft: Radius.circular(mine ? 14 : 4),
      bottomRight: Radius.circular(mine ? 4 : 14),
    );
    return Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: ConstrainedBox(
        constraints: BoxConstraints(
            maxWidth: MediaQuery.sizeOf(context).width * 0.78),
        child: Container(
          margin: const EdgeInsets.symmetric(vertical: 3),
          padding: const EdgeInsets.fromLTRB(11, 8, 11, 6),
          decoration: BoxDecoration(
            color: mine
                ? TfColors.mint.withValues(alpha: TfColors.isLight ? 0.16 : 0.15)
                : TfColors.surfaceHigh.withValues(alpha: TfColors.isLight ? 0.9 : 0.6),
            borderRadius: radius,
            border: Border.all(
              color: mine
                  ? TfColors.mint.withValues(alpha: 0.3)
                  : TfColors.line,
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (showSender && !mine)
                Padding(
                  padding: const EdgeInsets.only(bottom: 2),
                  child: Text(message.senderName,
                      style: TfType.label(size: 7.5, color: TfColors.mint)),
                ),
              if (message.replyPreview != null)
                Container(
                  margin: const EdgeInsets.only(bottom: 5),
                  padding:
                      const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                  decoration: BoxDecoration(
                    color: TfColors.ink.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Text(
                    message.replyPreview!,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: TfType.body(9.5, color: TfColors.textMuted),
                  ),
                ),
              Text(
                message.deleted ? 'Message deleted' : message.body,
                style: TfType.body(12.5,
                        color: message.deleted
                            ? TfColors.textMuted
                            : TfColors.text)
                    .copyWith(
                        height: 1.4,
                        fontStyle: message.deleted
                            ? FontStyle.italic
                            : FontStyle.normal),
              ),
              if (message.attachmentNames.isNotEmpty) ...[
                const SizedBox(height: 5),
                for (final name in message.attachmentNames)
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.attach_file_rounded,
                          size: 11, color: TfColors.cyan),
                      const SizedBox(width: 3),
                      Flexible(
                        child: Text(name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TfType.body(9.5, color: TfColors.cyan)),
                      ),
                    ],
                  ),
              ],
              const SizedBox(height: 2),
              Align(
                alignment: Alignment.bottomRight,
                child: Text(
                  formatClock(message.createdAt),
                  style: TfType.body(8, color: TfColors.textMuted),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
