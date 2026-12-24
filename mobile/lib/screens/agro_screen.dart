import 'package:flutter/material.dart';

import '../core/app_scope.dart';
import '../core/app_state.dart';
import '../core/design.dart';
import '../core/formatters.dart';
import '../core/models.dart';
import '../widgets/glass.dart';
import '../widgets/layout.dart';
import '../widgets/states.dart';

/// AGRO (Advisory Grower Reasoning Oracle) — the farm assistant workspace.
/// AGRO is advisory only, refuses unsafe control requests server-side, and
/// returns an explicit deterministic fallback when a live provider is absent.
class AgroScreen extends StatefulWidget {
  const AgroScreen({super.key});

  @override
  State<AgroScreen> createState() => _AgroScreenState();
}

class _AgroScreenState extends State<AgroScreen> {
  final _composer = TextEditingController();
  final _scroll = ScrollController();
  bool _started = false;
  bool _autoSelected = false;
  int? _loadingThread;
  String? _threadError;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    final controller = AppScope.read(context);
    if (!controller.assistantLoaded) controller.refreshAssistant();
  }

  @override
  void dispose() {
    _composer.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _open(int id) async {
    final controller = AppScope.read(context);
    controller.selectAssistantThread(id);
    setState(() {
      _loadingThread = id;
      _threadError = null;
    });
    try {
      await controller.loadAssistantMessages(id);
    } catch (error) {
      if (mounted) setState(() => _threadError = error.toString());
    } finally {
      if (mounted) setState(() => _loadingThread = null);
    }
    _scrollToEnd();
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

  Future<void> _newThread() async {
    final controller = AppScope.read(context);
    final thread = await controller.startAssistantThread();
    if (thread == null || !mounted) return;
    await _open(thread.id);
  }

  Future<void> _send(int threadId) async {
    final controller = AppScope.read(context);
    final text = _composer.text.trim();
    if (text.isEmpty || controller.assistantSending) return;
    final reply = await controller.sendAgroMessage(threadId, text);
    if (!mounted) return;
    if (reply != null) {
      _composer.clear();
      try {
        await controller.loadAssistantMessages(threadId);
      } catch (_) {
        // Keep the reply that was already appended locally.
      }
      _scrollToEnd();
    }
  }

  @override
  Widget build(BuildContext context) {
    final controller = AppScope.of(context);
    final width = MediaQuery.sizeOf(context).width;
    final wide = width >= 960;
    final selectedId = controller.selectedAssistantThreadId;
    final selected = controller.assistantThreads
        .where((t) => t.id == selectedId)
        .firstOrNull;

    if (wide &&
        !_autoSelected &&
        controller.assistantLoaded &&
        selected == null &&
        controller.assistantThreads.isNotEmpty) {
      _autoSelected = true;
      final first = controller.assistantThreads.first;
      WidgetsBinding.instance.addPostFrameCallback((_) => _open(first.id));
    }

    final list = _AgroThreadList(
      controller: controller,
      wide: wide,
      selectedId: wide ? selectedId : null,
      onOpen: _open,
      onNew: _newThread,
      onRefresh: controller.refreshAssistant,
    );
    final thread = selected == null
        ? EmptyState(
            icon: Icons.auto_awesome_rounded,
            title: controller.t('Ask AGRO about your farm', 'ඔබේ ගොවිපළ ගැන AGRO වෙතින් අසන්න'),
            message: controller.t(
              'AGRO explains trust-gated irrigation advice, sensor checks and energy readiness using your tenant-scoped farm context. It is advisory only.',
              'AGRO ඔබේ ආයතනයට සීමිත ගොවිපළ තොරතුරු භාවිතයෙන් විශ්වාසනීය ජල සම්පාදන උපදෙස්, සංවේදක පරීක්ෂණ සහ බලශක්ති තත්ත්වය පැහැදිලි කරයි. එය උපදෙස් පමණි.',
            ),
            action: TfButton(
              label: controller.t('Start a conversation', 'සංවාදයක් ආරම්භ කරන්න'),
              icon: Icons.add_comment_outlined,
              onPressed: _newThread,
            ),
          )
        : _AgroThreadPane(
            controller: controller,
            thread: selected,
            messages: controller.assistantMessages[selected.id] ?? const [],
            loading: _loadingThread == selected.id,
            sending: controller.assistantSending,
            error: _threadError,
            composer: _composer,
            scroll: _scroll,
            onBack: wide
                ? null
                : () {
                    controller.selectAssistantThread(null);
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
              title: 'AGRO',
              subtitle: controller.t(
                'Advisory farm intelligence · trust-gated context',
                'උපදේශක ගොවි බුද්ධිය · විශ්වාසයෙන් සීමිත තොරතුරු',
              ),
              showZone: false,
              showTrust: false,
              actions: [
                TfButton(
                  label: controller.t('New', 'නව'),
                  icon: Icons.add_rounded,
                  secondary: true,
                  onPressed: _newThread,
                ),
              ],
            ),
            const SizedBox(height: 14),
            Expanded(
              child: Row(
                children: [
                  SizedBox(width: 310, child: list),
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
            title: 'AGRO',
            subtitle: selected == null
                ? controller.t('Advisory farm assistant', 'උපදේශක ගොවි සහායක')
                : selected.title,
            showZone: false,
            showTrust: false,
            leading: selected != null
                ? TfIconButton(
                    icon: Icons.arrow_back_rounded,
                    tooltip: controller.t('Back to conversations', 'සංවාද වෙත ආපසු'),
                    onPressed: () {
                      controller.selectAssistantThread(null);
                      setState(() {});
                    },
                  )
                : null,
            actions: [
              TfIconButton(
                icon: Icons.add_rounded,
                tooltip: controller.t('New AGRO conversation', 'නව AGRO සංවාදය'),
                onPressed: _newThread,
              ),
            ],
          ),
          const SizedBox(height: 12),
          Expanded(child: selected == null ? list : thread),
        ],
      ),
    );
  }
}

class _AgroThreadList extends StatelessWidget {
  const _AgroThreadList({
    required this.controller,
    required this.wide,
    required this.selectedId,
    required this.onOpen,
    required this.onNew,
    required this.onRefresh,
  });

  final AppController controller;
  final bool wide;
  final int? selectedId;
  final ValueChanged<int> onOpen;
  final VoidCallback onNew;
  final Future<void> Function() onRefresh;

  @override
  Widget build(BuildContext context) {
    if (controller.assistantLoading && !controller.assistantLoaded) {
      return Center(
          child: CircularProgressIndicator(color: TfColors.mint));
    }
    if (controller.assistantError != null &&
        controller.assistantThreads.isEmpty) {
      return ErrorState(message: controller.assistantError!, onRetry: onRefresh);
    }
    return RefreshIndicator(
      onRefresh: onRefresh,
      color: TfColors.mint,
      backgroundColor: TfColors.surfaceHigh,
      child: controller.assistantThreads.isEmpty
          ? ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: EdgeInsets.only(bottom: pageBottomInset(context)),
              children: [
                const SizedBox(height: 34),
                EmptyState(
                  icon: Icons.auto_awesome_rounded,
                  title: controller.t('No AGRO threads yet', 'තවම AGRO සංවාද නැත'),
                  message: controller.t(
                    'Start a private assistant thread scoped to your farm and tenant.',
                    'ඔබේ ගොවිපළට සහ ආයතනයට සීමිත පුද්ගලික සහායක සංවාදයක් ආරම්භ කරන්න.',
                  ),
                  action: TfButton(
                    label: controller.t('Start a conversation', 'සංවාදයක් ආරම්භ කරන්න'),
                    icon: Icons.add_comment_outlined,
                    onPressed: onNew,
                  ),
                ),
              ],
            )
          : ListView.separated(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: EdgeInsets.only(bottom: pageBottomInset(context)),
              itemCount: controller.assistantThreads.length,
              separatorBuilder: (_, __) => const SizedBox(height: 8),
              itemBuilder: (context, index) {
                final t = controller.assistantThreads[index];
                final selected = t.id == selectedId;
                return GlassPanel(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
                  radius: TfRadius.md,
                  color: selected
                      ? TfColors.mint.withValues(alpha: 0.12)
                      : TfColors.surfaceGlass.withValues(alpha: 0.55),
                  borderColor: selected
                      ? TfColors.mint.withValues(alpha: 0.35)
                      : TfColors.line,
                  onTap: () => onOpen(t.id),
                  semanticLabel: 'Open AGRO thread ${t.title}',
                  child: Row(
                    children: [
                      Icon(Icons.auto_awesome_rounded,
                          size: 16, color: TfColors.mint),
                      const SizedBox(width: 9),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(t.title,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TfType.title(12.5)),
                            const SizedBox(height: 2),
                            Text(
                              t.lastMessage?.isNotEmpty == true
                                  ? t.lastMessage!
                                  : 'New conversation',
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: TfType.body(10,
                                  color: TfColors.textMuted),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                );
              },
            ),
    );
  }
}

class _AgroThreadPane extends StatelessWidget {
  const _AgroThreadPane({
    required this.controller,
    required this.thread,
    required this.messages,
    required this.loading,
    required this.sending,
    required this.error,
    required this.composer,
    required this.scroll,
    required this.onBack,
    required this.onRetry,
    required this.onSend,
  });

  final AppController controller;
  final AssistantThread thread;
  final List<AssistantMessage> messages;
  final bool loading;
  final bool sending;
  final String? error;
  final TextEditingController composer;
  final ScrollController scroll;
  final VoidCallback? onBack;
  final VoidCallback onRetry;
  final VoidCallback onSend;

  @override
  Widget build(BuildContext context) {
    final narrow = MediaQuery.sizeOf(context).width < 960;
    final latestReply = messages.where((m) => !m.isUser).lastOrNull;
    final providerLabel = latestReply == null
        ? controller.t('Advisory only', 'උපදේශ පමණි')
        : latestReply.degraded
            ? controller.t('Deterministic fallback', 'නිශ්චිත විකල්ප පිළිතුර')
            : 'Gemini';
    return GlassPanel(
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
      radius: TfRadius.lg,
      child: Column(
        children: [
          Row(
            children: [
              if (onBack != null)
                IconButton(
                  tooltip: controller.t('Back', 'ආපසු'),
                  onPressed: onBack,
                  icon: Icon(Icons.arrow_back_rounded,
                      size: 18, color: TfColors.textDim),
                  visualDensity: VisualDensity.compact,
                ),
              Container(
                width: 30,
                height: 30,
                decoration: BoxDecoration(
                  color: TfColors.mint.withValues(alpha: 0.12),
                  shape: BoxShape.circle,
                  border:
                      Border.all(color: TfColors.mint.withValues(alpha: 0.3)),
                ),
                child: Icon(Icons.auto_awesome_rounded,
                    size: 15, color: TfColors.mint),
              ),
              const SizedBox(width: 9),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('AGRO',
                        style: TfType.title(14, color: TfColors.text)),
                    Text(
                      '${controller.t('Advisory only', 'උපදේශ පමණි')} · $providerLabel',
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
          Container(
              height: 1,
              margin: const EdgeInsets.only(bottom: 6),
              color: TfColors.line),
          if (controller.assistantError != null || error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: InlineNotice(
                message: controller.assistantError ?? error!,
                color: TfColors.amber,
                icon: Icons.error_outline_rounded,
              ),
            ),
          Expanded(
            child: loading && messages.isEmpty
                ? Center(
                    child: CircularProgressIndicator(color: TfColors.mint))
                : messages.isEmpty
                    ? EmptyState(
                        icon: Icons.auto_awesome_rounded,
                        title: controller.t('What can AGRO help with?',
                            'AGRO කුමකට උදව් කළ හැකිද?'),
                        message: controller.t(
                          'Ask about soil moisture, sensor trust, irrigation timing or energy readiness. AGRO cannot operate equipment and never invents readings.',
                          'පස් තෙතමනය, සංවේදක විශ්වාසය, ජල සම්පාදන වේලාව හෝ බලශක්ති සූදානම ගැන අසන්න. AGRO උපකරණ ක්‍රියාත්මක කළ නොහැකි අතර දත්ත නිර්මාණය නොකරයි.',
                        ),
                      )
                    : ListView.builder(
                        controller: scroll,
                        padding: const EdgeInsets.symmetric(vertical: 6),
                        itemCount: messages.length,
                        itemBuilder: (context, index) =>
                            _AgroBubble(message: messages[index]),
                      ),
          ),
          if (sending)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Row(
                children: [
                  SizedBox(
                    width: 12,
                    height: 12,
                    child: CircularProgressIndicator(
                        strokeWidth: 1.8, color: TfColors.mint),
                  ),
                  const SizedBox(width: 7),
                  Text(
                    controller.t('AGRO is thinking…', 'AGRO සිතමින්…'),
                    style: TfType.body(10, color: TfColors.textMuted),
                  ),
                ],
              ),
            ),
          Text(
            controller.t(
              'AGRO is advisory-only and cannot switch pumps, valves or equipment. Verify field conditions before acting.',
              'AGRO උපදේශ පමණි; පොම්ප, කවාකාර හෝ උපකරණ ක්‍රියාත්මක කළ නොහැක. ක්‍රියා කිරීමට පෙර ක්ෂේත්‍ර තත්ත්වය තහවුරු කරන්න.',
            ),
            style: TfType.body(8.8, color: TfColors.textMuted),
            textAlign: TextAlign.center,
          ),
          const SizedBox(height: 6),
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
                          'Ask AGRO about your farm…', 'ඔබේ ගොවිපළ ගැන AGRO වෙතින් අසන්න…'),
                      isDense: true,
                      contentPadding: const EdgeInsets.symmetric(
                          horizontal: 14, vertical: 11),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                Semantics(
                  button: true,
                  label: controller.t('Send to AGRO', 'AGRO වෙත යවන්න'),
                  child: IconButton(
                    onPressed: sending ? null : onSend,
                    style: IconButton.styleFrom(
                      backgroundColor: TfColors.mint,
                      foregroundColor:
                          TfColors.isLight ? Colors.white : TfColors.ink,
                      minimumSize: const Size(42, 42),
                    ),
                    icon: const Icon(Icons.send_rounded, size: 18),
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

class _AgroBubble extends StatelessWidget {
  const _AgroBubble({required this.message});

  final AssistantMessage message;

  @override
  Widget build(BuildContext context) {
    final mine = message.isUser;
    return Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: ConstrainedBox(
        constraints: BoxConstraints(
            maxWidth: MediaQuery.sizeOf(context).width * 0.84),
        child: Container(
          margin: const EdgeInsets.symmetric(vertical: 4),
          padding: const EdgeInsets.fromLTRB(12, 9, 12, 8),
          decoration: BoxDecoration(
            color: mine
                ? TfColors.mint.withValues(alpha: TfColors.isLight ? 0.16 : 0.15)
                : TfColors.surfaceHigh.withValues(alpha: TfColors.isLight ? 0.92 : 0.65),
            borderRadius: BorderRadius.only(
              topLeft: const Radius.circular(14),
              topRight: const Radius.circular(14),
              bottomLeft: Radius.circular(mine ? 14 : 4),
              bottomRight: Radius.circular(mine ? 4 : 14),
            ),
            border: Border.all(
              color: mine
                  ? TfColors.mint.withValues(alpha: 0.3)
                  : TfColors.line,
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (!mine)
                Padding(
                  padding: const EdgeInsets.only(bottom: 4),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.auto_awesome_rounded,
                          size: 10, color: TfColors.mint),
                      const SizedBox(width: 4),
                      Text('AGRO',
                          style: TfType.label(size: 7.5, color: TfColors.mint)),
                      if (message.degraded) ...[
                        const SizedBox(width: 6),
                        Text('FALLBACK',
                            style: TfType.label(
                                size: 7, color: TfColors.amber)),
                      ],
                    ],
                  ),
                ),
              SelectableText(
                message.content,
                style: TfType.body(12.5, color: TfColors.text)
                    .copyWith(height: 1.5),
              ),
              if (message.citations.isNotEmpty) ...[
                const SizedBox(height: 7),
                Wrap(
                  spacing: 5,
                  runSpacing: 4,
                  children: [
                    for (final c in message.citations.take(4))
                      Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 6, vertical: 2),
                        decoration: BoxDecoration(
                          color: TfColors.cyan.withValues(alpha: 0.1),
                          borderRadius: BorderRadius.circular(TfRadius.pill),
                          border: Border.all(
                              color: TfColors.cyan.withValues(alpha: 0.22)),
                        ),
                        child: Text(
                          c.length > 34 ? '${c.substring(0, 34)}…' : c,
                          style: TfType.body(8.5, color: TfColors.cyan),
                        ),
                      ),
                  ],
                ),
              ],
              const SizedBox(height: 4),
              Text(formatClock(message.createdAt),
                  style: TfType.body(8, color: TfColors.textMuted)),
            ],
          ),
        ),
      ),
    );
  }
}
