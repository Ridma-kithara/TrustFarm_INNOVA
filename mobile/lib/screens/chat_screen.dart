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
  ChatMessage? _replyTo;
  ChatMessage? _editing;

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
    final editing = _editing;
    final reply = _replyTo;
    if (editing != null) {
      setState(() => _sending = true);
      final ok = await controller.editMessage(conversationId, editing.id, text);
      if (!mounted) return;
      setState(() {
        _sending = false;
        if (ok) {
          _composer.clear();
          _editing = null;
          _replyTo = null;
        }
      });
      return;
    }
    setState(() => _sending = true);
    final sent = await controller.sendChatMessage(conversationId, text,
        replyToId: reply?.id);
    if (!mounted) return;
    setState(() {
      _sending = false;
      if (sent != null) {
        _composer.clear();
        _replyTo = null;
      }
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

  // ------------------------------------------------------------- actions

  void _toast(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
  }

  void _startReply(ChatMessage message) {
    setState(() {
      _editing = null;
      _replyTo = message;
    });
  }

  void _startEdit(ChatMessage message) {
    setState(() {
      _replyTo = null;
      _editing = message;
      _composer.text = message.body;
    });
  }

  Future<void> _openNewChat() async {
    final controller = AppScope.read(context);
    await controller.loadContacts();
    if (!mounted) return;
    final name = TextEditingController();
    final description = TextEditingController();
    var group = false;
    final selected = <int>{};
    final created = await showDialog<ChatConversation?>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: Text(controller.t('New conversation', 'නව සංවාදය')),
          content: SizedBox(
            width: 420,
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(controller.t('Group conversation', 'කණ්ඩායම් සංවාදය')),
                    value: group,
                    onChanged: (v) => setDialogState(() => group = v),
                  ),
                  if (group) ...[
                    TextField(
                      controller: name,
                      decoration: InputDecoration(
                          labelText: controller.t('Group name', 'කණ්ඩායමේ නම')),
                    ),
                    const SizedBox(height: 8),
                    TextField(
                      controller: description,
                      decoration: InputDecoration(
                          labelText:
                              controller.t('Description (optional)', 'විස්තර (අත්‍යවශ්‍ය නොවේ)')),
                    ),
                    const SizedBox(height: 8),
                  ],
                  if (controller.chatContacts.isEmpty)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 12),
                      child: Text(controller.t('No contacts available yet.',
                          'තවම සම්බන්ධතා නැත.')),
                    ),
                  for (final contact in controller.chatContacts)
                    CheckboxListTile(
                      contentPadding: EdgeInsets.zero,
                      dense: true,
                      value: selected.contains(contact.userId),
                      title: Text(contact.name),
                      subtitle: Text(contact.role),
                      onChanged: (checked) {
                        if (contact.userId == controller.user?.id) return;
                        setDialogState(() {
                          if (checked == true) {
                            selected.add(contact.userId);
                          } else {
                            selected.remove(contact.userId);
                          }
                        });
                      },
                    ),
                ],
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: Text(controller.t('Cancel', 'අවලංගු')),
            ),
            FilledButton(
              onPressed: selected.isEmpty
                  ? null
                  : () async {
                      if (group && name.text.trim().length < 2) {
                        _toast(controller.t('Enter a group name', 'කණ්ඩායමේ නමක් ඇතුළත් කරන්න'));
                        return;
                      }
                      if (!group && selected.length != 1) {
                        _toast(controller.t('Choose one person for a direct chat',
                            'සෘජු කතාබහක් සඳහා එක් අයෙකු තෝරන්න'));
                        return;
                      }
                      final conv = await controller.createConversation(
                        type: group ? 'group' : 'direct',
                        name: group ? name.text : null,
                        description: group ? description.text : null,
                        participantUserIds: selected.toList(),
                      );
                      if (context.mounted) Navigator.pop(context, conv);
                    },
              child: Text(controller.t('Start chat', 'ආරම්භ කරන්න')),
            ),
          ],
        ),
      ),
    );
    if (created != null && mounted) {
      await _open(created.id);
    }
  }

  Future<void> _messageActions(ChatConversation conv, ChatMessage message) async {
    final controller = AppScope.read(context);
    final mine = message.senderUserId == controller.user?.id;
    const reactions = ['👍', '❤️', '😂', '👀', '✅', '🙏'];
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (sheetContext) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(controller.t('Message actions', 'පණිවිඩ ක්‍රියා'),
                  style: TfType.title(14)),
              const SizedBox(height: 8),
              Wrap(
                spacing: 6,
                children: [
                  for (final emoji in reactions)
                    ActionChip(
                      label: Text(emoji, style: const TextStyle(fontSize: 16)),
                      onPressed: () async {
                        Navigator.pop(sheetContext);
                        await controller.toggleReaction(conv.id, message.id, emoji);
                      },
                    ),
                ],
              ),
              const SizedBox(height: 6),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  if (!message.deleted)
                    ActionChip(
                      avatar: const Icon(Icons.reply_rounded, size: 16),
                      label: Text(controller.t('Reply', 'පිළිතුරු')),
                      onPressed: () {
                        Navigator.pop(sheetContext);
                        _startReply(message);
                      },
                    ),
                  if (mine && !message.deleted && message.kind == 'text')
                    ActionChip(
                      avatar: const Icon(Icons.edit_outlined, size: 16),
                      label: Text(controller.t('Edit', 'සංස්කරණය')),
                      onPressed: () {
                        Navigator.pop(sheetContext);
                        _startEdit(message);
                      },
                    ),
                  ActionChip(
                    avatar: Icon(
                        message.starred
                            ? Icons.star_rounded
                            : Icons.star_outline_rounded,
                        size: 16),
                    label: Text(message.starred
                        ? controller.t('Unstar', 'තරු ඉවත් කරන්න')
                        : controller.t('Star', 'තරු කරන්න')),
                    onPressed: () async {
                      Navigator.pop(sheetContext);
                      await controller.toggleStar(conv.id, message.id);
                    },
                  ),
                  ActionChip(
                    avatar: Icon(
                        message.pinned
                            ? Icons.push_pin_rounded
                            : Icons.push_pin_outlined,
                        size: 16),
                    label: Text(message.pinned
                        ? controller.t('Unpin', 'අනුමැතිය ඉවත් කරන්න')
                        : controller.t('Pin', 'අනුමත කරන්න')),
                    onPressed: () async {
                      Navigator.pop(sheetContext);
                      await controller.togglePin(conv.id, message.id);
                    },
                  ),
                  if (mine || conv.isOwner || conv.canManage)
                    ActionChip(
                      avatar: const Icon(Icons.delete_outline_rounded, size: 16),
                      label: Text(controller.t('Delete', 'මකන්න')),
                      onPressed: () async {
                        Navigator.pop(sheetContext);
                        final ok =
                            await controller.deleteMessage(conv.id, message.id);
                        if (mounted) {
                          if (!ok) {
                            _toast(controller.chatError ??
                                controller.t('Could not delete message',
                                    'පණිවිඩය මැකිය නොහැක'));
                          }
                        }
                      },
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _showGroupInfo(ChatConversation conv) async {
    final controller = AppScope.read(context);
    await controller.loadContacts();
    await controller.loadCalls(conv.id);
    await controller.loadIceConfig();
    if (!mounted) return;
    final name = TextEditingController(text: conv.title);
    final description = TextEditingController(text: conv.description);
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (sheetContext) => StatefulBuilder(
        builder: (sheetContext, setSheetState) {
          final current = controller.conversations
                  .where((c) => c.id == conv.id)
                  .firstOrNull ??
              conv;
          final calls = controller.callsByConversation[conv.id] ?? const [];
          final existingIds = current.participants.map((p) => p.userId).toSet();
          final addable = controller.chatContacts
              .where((c) => !existingIds.contains(c.userId))
              .toList();
          final ice = controller.iceConfig;
          return SafeArea(
            child: Padding(
              padding: EdgeInsets.fromLTRB(
                  16, 0, 16, 16 + MediaQuery.viewInsetsOf(sheetContext).bottom),
              child: SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                        current.isGroup
                            ? controller.t('Group details', 'කණ්ඩායම් විස්තර')
                            : controller.t('Conversation details', 'සංවාද විස්තර'),
                        style: TfType.title(15)),
                    const SizedBox(height: 10),
                    if (current.isGroup && current.canManage) ...[
                      TextField(
                        controller: name,
                        decoration: InputDecoration(
                            labelText: controller.t('Group name', 'කණ්ඩායමේ නම')),
                      ),
                      const SizedBox(height: 8),
                      TextField(
                        controller: description,
                        decoration: InputDecoration(
                            labelText: controller.t('Description', 'විස්තර')),
                      ),
                      const SizedBox(height: 8),
                      TfButton(
                        label: controller.t('Save group details', 'සුරකින්න'),
                        secondary: true,
                        icon: Icons.save_outlined,
                        onPressed: () async {
                          final updated = await controller.updateConversation(
                              current.id,
                              name: name.text,
                              description: description.text);
                          if (updated != null) {
                            _toast(controller.t('Group updated', 'කණ්ඩායම යාවත්කාලීන විය'));
                          }
                        },
                      ),
                      const SizedBox(height: 10),
                    ],
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: [
                        ActionChip(
                          avatar: Icon(
                              current.muted
                                  ? Icons.notifications_off_rounded
                                  : Icons.notifications_active_outlined,
                              size: 16),
                          label: Text(current.muted
                              ? controller.t('Unmute', 'නිශ්ශබ්දය ඉවත් කරන්න')
                              : controller.t('Mute', 'නිශ්ශබ්ද කරන්න')),
                          onPressed: () async {
                            await controller.updateConversationState(current.id,
                                muted: !current.muted);
                            setSheetState(() {});
                          },
                        ),
                        ActionChip(
                          avatar: Icon(
                              current.pinned
                                  ? Icons.push_pin_rounded
                                  : Icons.push_pin_outlined,
                              size: 16),
                          label: Text(current.pinned
                              ? controller.t('Unpin chat', 'අනුමැතිය ඉවත් කරන්න')
                              : controller.t('Pin chat', 'චැට් එක අනුමත කරන්න')),
                          onPressed: () async {
                            await controller.updateConversationState(current.id,
                                pinned: !current.pinned);
                            setSheetState(() {});
                          },
                        ),
                        ActionChip(
                          avatar: const Icon(Icons.archive_outlined, size: 16),
                          label: Text(controller.t('Archive', 'සංරක්ෂණය')),
                          onPressed: () async {
                            final ok = await controller.updateConversationState(
                                current.id,
                                archived: true);
                            if (ok && sheetContext.mounted) {
                              Navigator.pop(sheetContext);
                              if (mounted) setState(() {});
                            }
                          },
                        ),
                        ActionChip(
                          avatar: const Icon(Icons.exit_to_app_rounded, size: 16),
                          label: Text(current.isGroup
                              ? controller.t('Leave group', 'කණ්ඩායමෙන් ඉවත් වන්න')
                              : controller.t('Delete chat', 'චැට් එක මකන්න')),
                          onPressed: () async {
                            final ok = await controller.removeParticipant(
                                current.id, controller.user!.id);
                            if (ok && sheetContext.mounted) {
                              Navigator.pop(sheetContext);
                              if (mounted) setState(() {});
                            }
                          },
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    Text(
                        '${controller.t('Participants', 'සහභාගිවන්නන්')} (${current.participants.length})',
                        style: TfType.label(size: 9, color: TfColors.textMuted)),
                    const SizedBox(height: 4),
                    for (final participant in current.participants)
                      ListTile(
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        leading: Icon(Icons.person_outline_rounded,
                            size: 18, color: TfColors.textDim),
                        title: Text(participant.name),
                        subtitle: Text(participant.role),
                        trailing: (current.canManage &&
                                participant.userId != current.participants
                                    .firstOrNull?.userId)
                            ? IconButton(
                                tooltip: controller.t('Remove', 'ඉවත් කරන්න'),
                                icon: const Icon(Icons.person_remove_outlined,
                                    size: 18),
                                onPressed: () async {
                                  await controller.removeParticipant(
                                      current.id, participant.userId);
                                  setSheetState(() {});
                                },
                              )
                            : null,
                      ),
                    if (current.isGroup && current.canManage && addable.isNotEmpty) ...[
                      const SizedBox(height: 4),
                      Text(
                          controller.t('Add participant', 'සහභාගිවන්නෙකු එක් කරන්න'),
                          style: TfType.label(size: 9, color: TfColors.textMuted)),
                      Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: [
                          for (final contact in addable)
                            ActionChip(
                              avatar: const Icon(Icons.person_add_alt_1_outlined,
                                  size: 15),
                              label: Text(contact.name),
                              onPressed: () async {
                                await controller.addParticipant(
                                    current.id, contact.userId);
                                setSheetState(() {});
                              },
                            ),
                        ],
                      ),
                    ],
                    const SizedBox(height: 14),
                    Row(
                      children: [
                        Expanded(
                          child: Text(controller.t('Calls', 'ඇමතුම්'),
                              style: TfType.label(
                                  size: 9, color: TfColors.textMuted)),
                        ),
                        IconButton(
                          tooltip: controller.t('Audio call', 'ශ්‍රව්‍ය ඇමතුම'),
                          onPressed: () async {
                            final call = await controller.startCall(current.id,
                                kind: 'audio');
                            if (call == null) {
                              _toast(controller.chatError ?? 'Call failed');
                            }
                            if (sheetContext.mounted) setSheetState(() {});
                          },
                          icon: Icon(Icons.call_outlined,
                              size: 19, color: TfColors.mint),
                        ),
                        IconButton(
                          tooltip: controller.t('Video call', 'වීඩියෝ ඇමතුම'),
                          onPressed: () async {
                            final call = await controller.startCall(current.id,
                                kind: 'video');
                            if (call == null) {
                              _toast(controller.chatError ?? 'Call failed');
                            }
                            if (sheetContext.mounted) setSheetState(() {});
                          },
                          icon: Icon(Icons.videocam_outlined,
                              size: 20, color: TfColors.cyan),
                        ),
                      ],
                    ),
                    if (ice != null)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 6),
                        child: Text(
                          ice.turnConfigured
                              ? controller.t(
                                  'STUN + TURN configured${ice.turnEphemeral ? " (ephemeral)" : ""}; SFU: ${ice.sfuConfigured ? "configured" : "none"}. Native WebRTC media requires an RTC plugin.',
                                  'STUN + TURN සකසා ඇත; SFU: ${ice.sfuConfigured ? "සකසා ඇත" : "නැත"}.')
                              : controller.t(
                                  'No TURN relay configured; cross-network calls may fail. SFU: ${ice.sfuConfigured ? "configured" : "none"}.',
                                  'TURN සකසා නැත; ඇමතුම් අසාර්ථක විය හැක.'),
                          style: TfType.body(10.5, color: TfColors.textMuted),
                        ),
                      ),
                    if (calls.isEmpty)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 8),
                        child: Text(controller.t('No calls yet.', 'තවම ඇමතුම් නැත.'),
                            style: TfType.body(11, color: TfColors.textMuted)),
                      )
                    else
                      for (final call in calls.take(6))
                        ListTile(
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          leading: Icon(
                              call.kind == 'video'
                                  ? Icons.videocam_outlined
                                  : Icons.call_outlined,
                              size: 18,
                              color: call.isActive
                                  ? TfColors.mint
                                  : TfColors.textMuted),
                          title: Text(
                              '${call.kind} · ${call.status}${call.myStatus != null ? " · you: ${call.myStatus}" : ""}'),
                          subtitle: Text(
                              '${timeAgo(call.createdAt)} · ${call.initiatorName}'),
                          trailing: call.isIncoming
                              ? Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    IconButton(
                                      tooltip: controller.t('Accept', 'පිළිගන්න'),
                                      icon: Icon(Icons.call_rounded,
                                          color: TfColors.mint, size: 19),
                                      onPressed: () async {
                                        await controller.callAction(
                                            current.id, call.id, 'accept');
                                        if (sheetContext.mounted) setSheetState(() {});
                                      },
                                    ),
                                    IconButton(
                                      tooltip: controller.t('Decline', 'ප්‍රතික්ෂේප'),
                                      icon: Icon(Icons.call_end_rounded,
                                          color: TfColors.red, size: 19),
                                      onPressed: () async {
                                        await controller.callAction(
                                            current.id, call.id, 'decline');
                                        if (sheetContext.mounted) setSheetState(() {});
                                      },
                                    ),
                                  ],
                                )
                              : call.isActive &&
                                      (call.myStatus == 'accepted' ||
                                          call.myStatus == 'invited')
                                  ? IconButton(
                                      tooltip: controller.t('End call', 'අවසන් කරන්න'),
                                      icon: Icon(Icons.call_end_rounded,
                                          color: TfColors.red, size: 19),
                                      onPressed: () async {
                                        await controller.callAction(
                                            current.id, call.id, 'end');
                                        if (sheetContext.mounted) setSheetState(() {});
                                      },
                                    )
                                  : null,
                        ),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );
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
      onNewChat: _openNewChat,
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
            replyTo: _replyTo,
            editing: _editing,
            onCancelReply: () => setState(() {
              _replyTo = null;
              _editing = null;
              _composer.clear();
            }),
            onMessageLongPress: (m) => _messageActions(selected, m),
            onOpenInfo: () => _showGroupInfo(selected),
            onStartCall: (kind) async {
              final call = await controller.startCall(selected.id, kind: kind);
              if (call == null) {
                _toast(controller.chatError ?? 'Call could not be started');
              } else {
                _toast(controller.t('Call started — signalling ready',
                    'ඇමතුම ආරම්භ විය'));
              }
            },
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
                  icon: Icons.add_comment_outlined,
                  tooltip: controller.t('New conversation', 'නව සංවාදය'),
                  onPressed: _openNewChat,
                ),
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
              if (selected == null)
                TfIconButton(
                  icon: Icons.add_comment_outlined,
                  tooltip: controller.t('New conversation', 'නව සංවාදය'),
                  onPressed: _openNewChat,
                ),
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
    required this.onNewChat,
  });

  final AppController controller;
  final int? selectedId;
  final ValueChanged<int> onOpen;
  final Future<void> Function() onRefresh;
  final VoidCallback onNewChat;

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
                    'Start a direct or group chat with your farm team. Conversations are tenant-isolated and synced with the web workspace.',
                    'ඔබේ ගොවි කණ්ඩායම සමඟ සෘජු හෝ කණ්ඩායම් කතාබහක් ආරම්භ කරන්න.',
                  ),
                  action: TfButton(
                    label: controller.t('New conversation', 'නව සංවාදය'),
                    icon: Icons.add_comment_outlined,
                    onPressed: onNewChat,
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
    required this.replyTo,
    required this.editing,
    required this.onCancelReply,
    required this.onMessageLongPress,
    required this.onOpenInfo,
    required this.onStartCall,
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
  final ChatMessage? replyTo;
  final ChatMessage? editing;
  final VoidCallback onCancelReply;
  final ValueChanged<ChatMessage> onMessageLongPress;
  final VoidCallback onOpenInfo;
  final ValueChanged<String> onStartCall;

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
                tooltip: controller.t('Audio call', 'ශ්‍රව්‍ය ඇමතුම'),
                onPressed: () => onStartCall('audio'),
                icon: Icon(Icons.call_outlined,
                    size: 17, color: TfColors.mint),
                visualDensity: VisualDensity.compact,
              ),
              IconButton(
                tooltip: controller.t('Video call', 'වීඩියෝ ඇමතුම'),
                onPressed: () => onStartCall('video'),
                icon: Icon(Icons.videocam_outlined,
                    size: 18, color: TfColors.cyan),
                visualDensity: VisualDensity.compact,
              ),
              IconButton(
                tooltip: conversation.isGroup
                    ? controller.t('Group details', 'කණ්ඩායම් විස්තර')
                    : controller.t('Conversation details', 'සංවාද විස්තර'),
                onPressed: onOpenInfo,
                icon: Icon(Icons.info_outline_rounded,
                    size: 17, color: TfColors.textMuted),
                visualDensity: VisualDensity.compact,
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
                                onLongPress: () => onMessageLongPress(m),
                              );
                            },
                          ),
          ),
          if (replyTo != null || editing != null)
            Container(
              width: double.infinity,
              margin: const EdgeInsets.only(bottom: 6),
              padding: const EdgeInsets.fromLTRB(10, 6, 4, 6),
              decoration: BoxDecoration(
                color: TfColors.cyan.withValues(alpha: 0.1),
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: TfColors.cyan.withValues(alpha: 0.3)),
              ),
              child: Row(
                children: [
                  Icon(editing != null
                      ? Icons.edit_outlined
                      : Icons.reply_rounded, size: 15, color: TfColors.cyan),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      editing != null
                          ? controller.t('Editing message', 'පණිවිඩය සංස්කරණය')
                          : '${controller.t('Replying to', 'පිළිතුරු')} ${replyTo!.senderName}: ${replyTo!.body}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TfType.body(10.5, color: TfColors.textDim),
                    ),
                  ),
                  IconButton(
                    tooltip: controller.t('Cancel', 'අවලංගු'),
                    visualDensity: VisualDensity.compact,
                    onPressed: onCancelReply,
                    icon: Icon(Icons.close_rounded,
                        size: 16, color: TfColors.textMuted),
                  ),
                ],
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
                      hintText: editing != null
                          ? controller.t('Edit message…', 'පණිවිඩය සංස්කරණය…')
                          : controller.t(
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
                        : Icon(editing != null
                            ? Icons.check_rounded
                            : Icons.send_rounded, size: 18),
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
    required this.onLongPress,
  });

  final ChatMessage message;
  final bool mine;
  final bool showSender;
  final VoidCallback onLongPress;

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
        child: GestureDetector(
          onLongPress: onLongPress,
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
                for (final attachment in message.attachments)
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(
                        attachment.isImage
                            ? Icons.image_outlined
                            : attachment.isVoice
                                ? Icons.mic_none_rounded
                                : Icons.attach_file_rounded,
                        size: 12,
                        color: TfColors.cyan,
                      ),
                      const SizedBox(width: 3),
                      Flexible(
                        child: Text(
                          '${attachment.filename} · ${attachment.scanStatus}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TfType.body(9.5, color: TfColors.cyan),
                        ),
                      ),
                    ],
                  ),
              ],
              if (message.reactions.isNotEmpty) ...[
                const SizedBox(height: 5),
                Wrap(
                  spacing: 4,
                  runSpacing: 3,
                  children: [
                    for (final reaction in message.reactions)
                      Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 6, vertical: 2),
                        decoration: BoxDecoration(
                          color: reaction.mine
                              ? TfColors.mint.withValues(alpha: 0.16)
                              : TfColors.surfaceHigh.withValues(alpha: 0.55),
                          borderRadius:
                              BorderRadius.circular(TfRadius.pill),
                          border: Border.all(
                              color: reaction.mine
                                  ? TfColors.mint.withValues(alpha: 0.4)
                                  : TfColors.line),
                        ),
                        child: Text(
                          '${reaction.emoji} ${reaction.count}',
                          style: TfType.body(9.5, color: TfColors.textDim),
                        ),
                      ),
                  ],
                ),
              ],
              const SizedBox(height: 2),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (message.starred)
                    Padding(
                      padding: const EdgeInsets.only(right: 3),
                      child: Icon(Icons.star_rounded,
                          size: 10, color: TfColors.gold),
                    ),
                  if (message.pinned)
                    Padding(
                      padding: const EdgeInsets.only(right: 3),
                      child: Icon(Icons.push_pin_rounded,
                          size: 10, color: TfColors.gold),
                    ),
                  if (message.edited && !message.deleted)
                    Padding(
                      padding: const EdgeInsets.only(right: 3),
                      child: Text(
                        'edited',
                        style: TfType.body(8, color: TfColors.textMuted),
                      ),
                    ),
                  Text(
                    formatClock(message.createdAt),
                    style: TfType.body(8, color: TfColors.textMuted),
                  ),
                ],
              ),
            ],
          ),
          ),
        ),
      ),
    );
  }
}
